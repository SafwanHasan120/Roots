import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Stack, StackProps, Duration, CfnOutput } from 'aws-cdk-lib';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { CfnSchedule } from 'aws-cdk-lib/aws-scheduler';
import { Role, ServicePrincipal, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { TableV2 } from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../..');
const SERVICES = path.join(REPO_ROOT, 'services/scrape');

export interface ScrapeStackProps extends StackProps {
  table: TableV2;
  /** SSM parameter holding a GitHub PAT. Optional: the scraper works unauthenticated. */
  githubTokenParameterName?: string;
}

/**
 * EventBridge Scheduler -> dispatcher Lambda -> SQS -> worker Lambda -> DynamoDB.
 *
 * A second schedule re-invokes the dispatcher in sweep mode after the queue has
 * drained. Kept in its own stack so `cdk destroy` here cannot touch the table.
 */
export class ScrapeStack extends Stack {
  /** Exposed so the ops stack can alarm on them. */
  public readonly dlq: Queue;
  public readonly dispatcher: NodejsFunction;
  public readonly worker: NodejsFunction;
  public readonly termWorker: NodejsFunction;
  public readonly termDlq: Queue;

  constructor(scope: Construct, id: string, props: ScrapeStackProps) {
    super(scope, id, props);
    const { table } = props;

    // --- queues -------------------------------------------------------------

    const dlq = new Queue(this, 'ScrapeDlq', {
      retentionPeriod: Duration.days(14),
    });

    // 300s, up from 120s. A large source (SimplifyJobs carries ~1,875 active
    // listings) needs headroom for batched upserts plus link probes. Lambda
    // bills actual milliseconds, not the ceiling, so raising this costs nothing
    // while the function finishes early.
    const workerTimeout = Duration.seconds(300);

    const queue = new Queue(this, 'ScrapeQueue', {
      // Must exceed the worker timeout or SQS redelivers a message that is
      // still being processed. 6x leaves room for a slow cold start.
      visibilityTimeout: Duration.seconds(workerTimeout.toSeconds() * 6),
      deadLetterQueue: {
        queue: dlq,
        // 3 deliveries total, then dead-letter. Transient GitHub 5xx and
        // throttles are what is worth retrying; a fault surviving three
        // attempts is a code or schema problem a fourth will not fix.
        maxReceiveCount: 3,
      },
    });

    // Term enrichment: one message per listing, fetched from a separate,
    // throttled consumer so slow job pages can never eat the scrape worker's
    // timeout or the account's 10-execution concurrency budget.
    const termDlq = new Queue(this, 'TermDlq', { retentionPeriod: Duration.days(14) });
    // A batch of 5 is processed sequentially with >=2s between same-host requests
    // (termWorker.HOST_SPACING_MS), so allow well over 5 x one slow fetch.
    const termTimeout = Duration.seconds(120);
    const termQueue = new Queue(this, 'TermQueue', {
      visibilityTimeout: Duration.seconds(termTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: termDlq, maxReceiveCount: 3 },
    });

    // --- bundling -----------------------------------------------------------

    const bundling = {
      format: 'esm' as const,
      target: 'node24',
      // The v3 SDK is present in the Lambda runtime, but bundling it pins the
      // version rather than inheriting whatever AWS ships this month.
      externalModules: [],
      // scraper.ts imports sources.json; esbuild inlines it.
      loader: { '.json': 'json' as const },
      banner:
        // aws-lambda-nodejs emits ESM, but some transitive deps still call
        // require(). This shim keeps them working under an ESM entry point.
        "import{createRequire}from'module';const require=createRequire(import.meta.url);",
    };

    const commonFnProps = {
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      logRetention: RetentionDays.ONE_WEEK,
      bundling,
      // The entry files live in services/, so the project root must be the
      // workspace root that contains both it and infra/. esbuild is therefore
      // a root-level devDependency — CDK runs the bundler with cwd set here.
      projectRoot: REPO_ROOT,
      depsLockFilePath: path.join(REPO_ROOT, 'pnpm-lock.yaml'),
      environment: {
        TABLE_NAME: table.tableName,
        NODE_OPTIONS: '--enable-source-maps',
      },
    };

    // --- functions ----------------------------------------------------------

    const dispatcher = new NodejsFunction(this, 'Dispatcher', {
      ...commonFnProps,
      entry: path.join(SERVICES, 'dispatcher.ts'),
      handler: 'handler',
      memorySize: 512,
      // Sweep mode pages every GSI1 shard and issues conditional updates, so it
      // needs materially longer than the fan-out path.
      timeout: Duration.seconds(120),
      environment: {
        ...commonFnProps.environment,
        QUEUE_URL: queue.queueUrl,
      },
    });

    const worker = new NodejsFunction(this, 'Worker', {
      ...commonFnProps,
      entry: path.join(SERVICES, 'worker.ts'),
      handler: 'handler',
      memorySize: 1024,
      timeout: workerTimeout,
      // No reservedConcurrentExecutions. This account's total concurrency limit
      // is 10 (the default for new accounts, not the familiar 1000), and Lambda
      // refuses any reservation that would drop unreserved capacity below 10 —
      // so every possible value is rejected here.
      //
      // Concurrency is bounded anyway: the dispatcher enqueues one message per
      // source (currently 2), and batchSize is 1, so at most 2 workers run at
      // once. Reinstate a reservation if the account limit is raised AND the
      // source count grows enough for fan-out to matter.
      environment: {
        ...commonFnProps.environment,
        TERM_QUEUE_URL: termQueue.queueUrl,
        ...(props.githubTokenParameterName
          ? { GITHUB_TOKEN_PARAM: props.githubTokenParameterName }
          : {}),
      },
    });

    const termWorker = new NodejsFunction(this, 'TermWorker', {
      ...commonFnProps,
      entry: path.join(SERVICES, 'termWorker.ts'),
      handler: 'handler',
      memorySize: 512,
      timeout: termTimeout,
    });

    termWorker.addEventSource(
      new SqsEventSource(termQueue, {
        batchSize: 5,
        maxBatchingWindow: Duration.seconds(10),
        // One bad record is retried on its own; the rest of the batch is kept.
        reportBatchItemFailures: true,
        // Hard cap on parallel executions. The account allows 10 in total and
        // reserved concurrency is unavailable, so this is what keeps term
        // fetching from starving the scrape and tailor workers.
        maxConcurrency: 2,
      }),
    );

    worker.addEventSource(
      new SqsEventSource(queue, {
        // One source per invocation. Deliberately no reportBatchItemFailures —
        // partial batch response is meaningless at batchSize 1.
        batchSize: 1,
      }),
    );

    // --- permissions --------------------------------------------------------

    queue.grantSendMessages(dispatcher);
    table.grantReadWriteData(dispatcher);
    table.grantReadWriteData(worker);
    table.grantReadWriteData(termWorker);
    termQueue.grantSendMessages(worker);

    // grantReadWriteData covers the table but not its indexes, which the sweep
    // queries directly.
    const indexArns = new PolicyStatement({
      actions: ['dynamodb:Query'],
      resources: [`${table.tableArn}/index/*`],
    });
    dispatcher.addToRolePolicy(indexArns);
    worker.addToRolePolicy(indexArns);

    if (props.githubTokenParameterName) {
      StringParameter.fromSecureStringParameterAttributes(this, 'GithubToken', {
        parameterName: props.githubTokenParameterName,
      }).grantRead(worker);
    }

    // --- schedules ----------------------------------------------------------

    const schedulerRole = new Role(this, 'SchedulerRole', {
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com'),
    });
    dispatcher.grantInvoke(schedulerRole);

    // Every 6 hours at 01:00/07:00/13:00/19:00 UTC. 13:00 is retained from the
    // original daily schedule (09:00 ET, ahead of the US workday).
    //
    // Cadence and SWEEP_GRACE_RUNS are coupled: the sweep counts RUNS, not
    // days, so quadrupling the frequency without widening that window would cut
    // the tolerance for a vanished listing from ~3 days to ~18 hours.
    //
    // Cost at this cadence is ~$0.22/month (measured: ~$0.001 per steady-state
    // run, since the SHA/ETag short-circuit means an unchanged source writes
    // nothing). Faster buys little — the upstream repos are hand-curated and
    // commit a few times a day at most.
    new CfnSchedule(this, 'ScrapeSchedule', {
      flexibleTimeWindow: { mode: 'OFF' },
      scheduleExpression: 'cron(0 1,7,13,19 * * ? *)',
      scheduleExpressionTimezone: 'UTC',
      description: '6-hourly internship scrape fan-out',
      target: {
        arn: dispatcher.functionArn,
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ mode: 'scrape' }),
        retryPolicy: { maximumRetryAttempts: 2, maximumEventAgeInSeconds: 3600 },
      },
    });

    // +15 min after each scrape. Measured drain time for the current three
    // sources (~2,300 listings) is ~20s, so the margin is large. If sources grow
    // substantially this becomes a race and should move to a queue-depth trigger.
    new CfnSchedule(this, 'SweepSchedule', {
      flexibleTimeWindow: { mode: 'OFF' },
      scheduleExpression: 'cron(15 1,7,13,19 * * ? *)',
      scheduleExpressionTimezone: 'UTC',
      description: 'Deactivate listings absent from source or aged out',
      target: {
        arn: dispatcher.functionArn,
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ mode: 'sweep' }),
        retryPolicy: { maximumRetryAttempts: 2, maximumEventAgeInSeconds: 3600 },
      },
    });

    // --- outputs ------------------------------------------------------------

    this.dlq = dlq;
    this.dispatcher = dispatcher;
    this.worker = worker;
    this.termWorker = termWorker;
    this.termDlq = termDlq;

    new CfnOutput(this, 'QueueUrl', { value: queue.queueUrl });
    new CfnOutput(this, 'DlqUrl', { value: dlq.queueUrl });
    new CfnOutput(this, 'DispatcherName', { value: dispatcher.functionName });
    new CfnOutput(this, 'TermQueueUrl', { value: termQueue.queueUrl });
    new CfnOutput(this, 'TermDlqUrl', { value: termDlq.queueUrl });
    new CfnOutput(this, 'WorkerName', { value: worker.functionName });
  }
}
