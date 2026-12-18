import path from 'path';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from '@playwright/test/reporter';
import * as XLSX from 'xlsx';

interface ExcelReporterOptions {
  outputFile?: string;
}

interface ReportRow {
  'Test Suite': string;
  'Test Case': string;
  Category: string;
  Status: string;
  'Duration (s)': number;
  'API Latency / Notes': string;
  'Clean Error Message': string;
}

export interface WorkingApiRecord {
  method: string;
  endpoint: string;
  url: string;
  status: number;
  latencyMs: number;
  contentType: string;
  payloadCheck: string;
  workingSmoothly: boolean;
  notes?: string;
}

interface RecordedTestApis {
  testTitle: string;
  relativeFile: string;
  records: WorkingApiRecord[];
}

interface WorkingApiRow {
  Method: string;
  Endpoint: string;
  'Status Code': string;
  Hits: number;
  'Min Latency (ms)': number;
  'Avg Latency (ms)': number;
  'Max Latency (ms)': number;
  'Content-Type': string;
  'Schema / Payload Check': string;
  'Health Status': string;
  'Observed In Tests': string;
  'Sample URL': string;
}

interface ApiDiagnosticRow {
  Method: string;
  Endpoint: string;
  'Status Code': number;
  'Latency (ms)': number;
  Category: string;
  Notes: string;
  'Observed In Test': string;
  URL: string;
}

const WORKING_API_ATTACHMENT_NAME = 'working-api-records';
const EXCEL_CELL_MAX_CHARS = 32000;

/**
 * Strips ANSI CSI, OSC, and 2-byte escape sequences from Playwright error output.
 */
function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(
    /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g,
    ''
  );
}

function truncateForExcel(value: string, maxLength = EXCEL_CELL_MAX_CHARS): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 18)}\n... [truncated]`;
}

function formatStatus(test: TestCase, result: TestResult): string {
  if (test.outcome() === 'flaky') {
    return 'FLAKY';
  }
  switch (result.status) {
    case 'passed':
      return 'PASSED';
    case 'failed':
      return 'FAILED';
    case 'timedOut':
      return 'TIMED OUT';
    case 'skipped':
      return 'SKIPPED';
    case 'interrupted':
      return 'INTERRUPTED';
    default:
      return String(result.status).toUpperCase();
  }
}

function inferCategory(test: TestCase, relativeFile: string, describeTitles: string[]): string {
  const categoryAnnotation = test.annotations.find(
    (ann) => ann.type.toLowerCase() === 'category' && ann.description
  );
  if (categoryAnnotation?.description) {
    return categoryAnnotation.description.trim();
  }

  if (test.tags.length > 0) {
    return test.tags.map((tag) => tag.replace(/^@/, '')).join(', ');
  }

  const lowerFile = relativeFile.toLowerCase();
  if (lowerFile.includes('auth')) {
    return 'Authentication & Session';
  }
  if (lowerFile.includes('validation')) {
    return 'Validation & Error Handling';
  }
  if (lowerFile.includes('api-health') || lowerFile.includes('api')) {
    return 'API Health & Rate Limiting';
  }

  if (describeTitles.length > 0) {
    return describeTitles[0];
  }

  return 'General';
}

function formatError(errors: TestError[]): string {
  if (!errors || errors.length === 0) {
    return '';
  }

  const formatted = errors
    .map((err, index) => {
      const rawMessage = err.message ?? err.value ?? err.stack ?? 'Unknown test failure';
      const cleaned = stripAnsi(rawMessage).trim();
      const location = err.location
        ? ` (${path.basename(err.location.file)}:${err.location.line}:${err.location.column})`
        : '';
      const prefix = errors.length > 1 ? `[${index + 1}] ` : '';
      return `${prefix}${cleaned}${location}`;
    })
    .filter(Boolean)
    .join('\n\n');

  return truncateForExcel(formatted);
}

function extractNotes(result: TestResult): string {
  const notes: string[] = [];

  if (result.retry > 0) {
    notes.push(`Retry #${result.retry}`);
  }

  for (const annotation of result.annotations) {
    const typeLower = annotation.type.toLowerCase();
    if (typeLower === 'category') {
      continue;
    }
    const desc = annotation.description ? stripAnsi(annotation.description).trim() : '';
    if (!desc && (typeLower === 'skip' || typeLower === 'fixme' || typeLower === 'fail')) {
      continue;
    }
    if (desc) {
      notes.push(
        typeLower === 'notes' || typeLower === 'note' || typeLower === 'info'
          ? desc
          : `[${annotation.type}] ${desc}`
      );
    } else {
      notes.push(`[${annotation.type}]`);
    }
  }

  return truncateForExcel(notes.join(' | '));
}

function computeColumnWidths(rows: Record<string, string | number>[], headers: string[]) {
  const maxWidths: Record<string, number> = {
    'Test Suite': 48,
    'Test Case': 52,
    Category: 30,
    Status: 15,
    'Duration (s)': 15,
    'API Latency / Notes': 65,
    'Clean Error Message': 80,
    Method: 10,
    Endpoint: 45,
    'Status Code': 16,
    Hits: 10,
    'Min Latency (ms)': 18,
    'Avg Latency (ms)': 18,
    'Max Latency (ms)': 18,
    'Latency (ms)': 16,
    'Content-Type': 28,
    'Schema / Payload Check': 36,
    'Health Status': 26,
    'Observed In Tests': 55,
    'Observed In Test': 45,
    'Sample URL': 65,
    URL: 65,
    Notes: 50,
  };

  return headers.map((header) => {
    let longest = header.length;
    for (const row of rows) {
      const cellValue = row[header];
      if (cellValue === undefined || cellValue === null) {
        continue;
      }
      const lines = String(cellValue).split(/\r?\n/);
      for (const line of lines) {
        if (line.length > longest) {
          longest = line.length;
        }
      }
    }
    const cap = maxWidths[header] ?? 60;
    const width = Math.min(Math.max(longest + 3, 12), cap);
    return { wch: width };
  });
}

function extractApiRecords(result: TestResult): WorkingApiRecord[] {
  const records: WorkingApiRecord[] = [];

  for (const attachment of result.attachments ?? []) {
    if (attachment.name === WORKING_API_ATTACHMENT_NAME && attachment.body) {
      try {
        const parsed = JSON.parse(attachment.body.toString('utf8'));
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.endpoint === 'string' && typeof item.method === 'string') {
              records.push(item as WorkingApiRecord);
            }
          }
        }
      } catch {
        // Ignore malformed attachment JSON
      }
    }
  }

  for (const annotation of result.annotations ?? []) {
    if (annotation.type.toLowerCase() === 'working-api' && annotation.description) {
      try {
        const parsed = JSON.parse(annotation.description);
        if (parsed && typeof parsed.endpoint === 'string' && typeof parsed.method === 'string') {
          records.push(parsed as WorkingApiRecord);
        }
      } catch {
        // Ignore non-JSON working-api annotations
      }
    }
  }

  return records;
}

function buildWorkingApiRows(recordedApis: RecordedTestApis[]): {
  workingRows: WorkingApiRow[];
  diagnosticRows: ApiDiagnosticRow[];
  smoothCallCount: number;
  avgSmoothLatencyMs: number;
  maxSmoothLatencyMs: number;
} {
  type GroupBucket = {
    method: string;
    endpoint: string;
    statuses: Set<number>;
    latencies: number[];
    contentTypes: Set<string>;
    payloadChecks: Set<string>;
    tests: Set<string>;
    sampleUrl: string;
  };

  const grouped = new Map<string, GroupBucket>();
  const diagnosticRows: ApiDiagnosticRow[] = [];
  let smoothCallCount = 0;
  let totalSmoothLatency = 0;
  let maxSmoothLatencyMs = 0;

  for (const entry of recordedApis) {
    for (const rec of entry.records) {
      const method = rec.method.toUpperCase();
      const normalizedContentType = (rec.contentType || 'unknown').split(';')[0].trim();

      if (rec.workingSmoothly && rec.status >= 200 && rec.status < 400) {
        const key = `${method} ${rec.endpoint}`;
        let bucket = grouped.get(key);
        if (!bucket) {
          bucket = {
            method,
            endpoint: rec.endpoint,
            statuses: new Set<number>(),
            latencies: [],
            contentTypes: new Set<string>(),
            payloadChecks: new Set<string>(),
            tests: new Set<string>(),
            sampleUrl: rec.url,
          };
          grouped.set(key, bucket);
        }

        bucket.statuses.add(rec.status);
        bucket.latencies.push(rec.latencyMs);
        if (normalizedContentType) {
          bucket.contentTypes.add(normalizedContentType);
        }
        if (rec.payloadCheck) {
          bucket.payloadChecks.add(rec.payloadCheck);
        }
        bucket.tests.add(entry.testTitle);

        smoothCallCount += 1;
        totalSmoothLatency += rec.latencyMs;
        if (rec.latencyMs > maxSmoothLatencyMs) {
          maxSmoothLatencyMs = rec.latencyMs;
        }
      } else {
        const category =
          rec.status === 429
            ? 'Rate Limit Enforced (429)'
            : rec.status >= 500
              ? 'Server Error (5xx)'
              : rec.status >= 400
                ? 'Client / Validation Error (4xx)'
                : 'Slow / Degraded Response';

        diagnosticRows.push({
          Method: method,
          Endpoint: rec.endpoint,
          'Status Code': rec.status,
          'Latency (ms)': Number(rec.latencyMs.toFixed(1)),
          Category: category,
          Notes: truncateForExcel(rec.notes || rec.payloadCheck || ''),
          'Observed In Test': entry.testTitle,
          URL: rec.url,
        });
      }
    }
  }

  const workingRows: WorkingApiRow[] = Array.from(grouped.values())
    .sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.method.localeCompare(b.method))
    .map((bucket) => {
      const minLatency = Math.min(...bucket.latencies);
      const maxLatency = Math.max(...bucket.latencies);
      const avgLatency =
        bucket.latencies.reduce((sum, val) => sum + val, 0) / bucket.latencies.length;

      const healthStatus =
        avgLatency <= 800 && maxLatency <= 1500
          ? 'Working Smoothly'
          : avgLatency <= 1500
            ? 'Working (Acceptable)'
            : 'Working (Slow)';

      return {
        Method: bucket.method,
        Endpoint: bucket.endpoint,
        'Status Code': Array.from(bucket.statuses)
          .sort((a, b) => a - b)
          .join(', '),
        Hits: bucket.latencies.length,
        'Min Latency (ms)': Number(minLatency.toFixed(1)),
        'Avg Latency (ms)': Number(avgLatency.toFixed(1)),
        'Max Latency (ms)': Number(maxLatency.toFixed(1)),
        'Content-Type': Array.from(bucket.contentTypes).join(', '),
        'Schema / Payload Check': truncateForExcel(Array.from(bucket.payloadChecks).join(' | ')),
        'Health Status': healthStatus,
        'Observed In Tests': truncateForExcel(Array.from(bucket.tests).join(', ')),
        'Sample URL': bucket.sampleUrl,
      };
    });

  return {
    workingRows,
    diagnosticRows,
    smoothCallCount,
    avgSmoothLatencyMs:
      smoothCallCount > 0 ? Number((totalSmoothLatency / smoothCallCount).toFixed(1)) : 0,
    maxSmoothLatencyMs: Number(maxSmoothLatencyMs.toFixed(1)),
  };
}

class ExcelReporter implements Reporter {
  private readonly outputFile: string;
  private rootDir: string = process.cwd();
  private recordedRows = new Map<string, ReportRow>();
  private recordedApisByTest = new Map<string, RecordedTestApis>();
  private runStartTime = new Date();

  constructor(options: ExcelReporterOptions = {}) {
    this.outputFile = options.outputFile ?? 'test-report.xlsx';
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig, _suite: Suite): void {
    this.rootDir = config.rootDir || process.cwd();
    this.recordedRows.clear();
    this.recordedApisByTest.clear();
    this.runStartTime = new Date();
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // Title path is: [root '', projectName, fileTitle, ...describeTitles, testTitle]
    const titlePath = test.titlePath();
    const projectName = titlePath[1] || test.parent?.project()?.name || '';
    const describeTitles = titlePath.slice(3, -1).filter(Boolean);

    const absoluteFile = test.location?.file || titlePath[2] || 'unknown';
    const relativeFile = path
      .relative(this.rootDir, absoluteFile)
      .replace(/\\/g, '/');

    const suiteSegments = [relativeFile, ...describeTitles].filter(Boolean).join(' > ');
    const suiteLabel = projectName ? `[${projectName}] ${suiteSegments}` : suiteSegments;

    const dedupeKey = `${test.id}::${test.repeatEachIndex}`;
    const errors = result.errors?.length ? result.errors : result.error ? [result.error] : [];

    this.recordedRows.set(dedupeKey, {
      'Test Suite': suiteLabel,
      'Test Case': test.title,
      Category: inferCategory(test, relativeFile, describeTitles),
      Status: formatStatus(test, result),
      'Duration (s)': Number((result.duration / 1000).toFixed(2)),
      'API Latency / Notes': extractNotes(result),
      'Clean Error Message': formatError(errors),
    });

    const apiRecords = extractApiRecords(result);
    if (apiRecords.length > 0) {
      this.recordedApisByTest.set(dedupeKey, {
        testTitle: test.title,
        relativeFile,
        records: apiRecords,
      });
    } else {
      this.recordedApisByTest.delete(dedupeKey);
    }
  }

  onEnd(result: FullResult): void {
    try {
      if (this.recordedRows.size === 0 && process.argv.includes('--list')) {
        return;
      }
      const headers: (keyof ReportRow)[] = [
        'Test Suite',
        'Test Case',
        'Category',
        'Status',
        'Duration (s)',
        'API Latency / Notes',
        'Clean Error Message',
      ];

      const rows = Array.from(this.recordedRows.values());
      const workbook = XLSX.utils.book_new();

      const resultsSheet =
        rows.length > 0
          ? XLSX.utils.json_to_sheet(rows, { header: headers as string[] })
          : XLSX.utils.aoa_to_sheet([headers as string[]]);

      resultsSheet['!cols'] = computeColumnWidths(
        rows as unknown as Record<string, string | number>[],
        headers as string[]
      );

      if (resultsSheet['!ref']) {
        resultsSheet['!autofilter'] = { ref: resultsSheet['!ref'] };
      }

      XLSX.utils.book_append_sheet(workbook, resultsSheet, 'Test Results');

      // Build Working APIs worksheet (smooth & healthy API responses)
      const {
        workingRows,
        diagnosticRows,
        smoothCallCount,
        avgSmoothLatencyMs,
        maxSmoothLatencyMs,
      } = buildWorkingApiRows(Array.from(this.recordedApisByTest.values()));

      const workingApiHeaders: (keyof WorkingApiRow)[] = [
        'Method',
        'Endpoint',
        'Status Code',
        'Hits',
        'Min Latency (ms)',
        'Avg Latency (ms)',
        'Max Latency (ms)',
        'Content-Type',
        'Schema / Payload Check',
        'Health Status',
        'Observed In Tests',
        'Sample URL',
      ];

      const workingApiSheet =
        workingRows.length > 0
          ? XLSX.utils.json_to_sheet(workingRows, { header: workingApiHeaders as string[] })
          : XLSX.utils.aoa_to_sheet([workingApiHeaders as string[]]);

      workingApiSheet['!cols'] = computeColumnWidths(
        workingRows as unknown as Record<string, string | number>[],
        workingApiHeaders as string[]
      );

      if (workingApiSheet['!ref']) {
        workingApiSheet['!autofilter'] = { ref: workingApiSheet['!ref'] };
      }

      XLSX.utils.book_append_sheet(workbook, workingApiSheet, 'Working APIs');

      if (diagnosticRows.length > 0) {
        const diagnosticHeaders: (keyof ApiDiagnosticRow)[] = [
          'Method',
          'Endpoint',
          'Status Code',
          'Latency (ms)',
          'Category',
          'Notes',
          'Observed In Test',
          'URL',
        ];
        const diagnosticSheet = XLSX.utils.json_to_sheet(diagnosticRows, {
          header: diagnosticHeaders as string[],
        });
        diagnosticSheet['!cols'] = computeColumnWidths(
          diagnosticRows as unknown as Record<string, string | number>[],
          diagnosticHeaders as string[]
        );
        if (diagnosticSheet['!ref']) {
          diagnosticSheet['!autofilter'] = { ref: diagnosticSheet['!ref'] };
        }
        XLSX.utils.book_append_sheet(workbook, diagnosticSheet, 'API Diagnostics');
      }

      // Build executive summary worksheet
      const total = rows.length;
      const passed = rows.filter((r) => r.Status === 'PASSED' || r.Status === 'FLAKY').length;
      const failed = rows.filter((r) => r.Status === 'FAILED').length;
      const timedOut = rows.filter((r) => r.Status === 'TIMED OUT').length;
      const skipped = rows.filter((r) => r.Status === 'SKIPPED').length;
      const passRate = total > 0 ? `${((passed / total) * 100).toFixed(1)}%` : '0.0%';

      const summaryRows = [
        { Metric: 'Run Status', Value: result.status.toUpperCase() },
        { Metric: 'Target Base URL', Value: process.env.BASE_URL || '(not set)' },
        { Metric: 'Started At', Value: this.runStartTime.toISOString() },
        { Metric: 'Total Run Duration (s)', Value: Number((result.duration / 1000).toFixed(2)) },
        { Metric: 'Total Test Cases', Value: total },
        { Metric: 'Passed (incl. Flaky)', Value: passed },
        { Metric: 'Failed', Value: failed },
        { Metric: 'Timed Out', Value: timedOut },
        { Metric: 'Skipped', Value: skipped },
        { Metric: 'Pass Rate', Value: passRate },
        { Metric: 'Working APIs (Unique Endpoints)', Value: workingRows.length },
        { Metric: 'Total Smooth API Calls', Value: smoothCallCount },
        { Metric: 'Avg Working API Latency (ms)', Value: avgSmoothLatencyMs },
        { Metric: 'Max Working API Latency (ms)', Value: maxSmoothLatencyMs },
      ];

      const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
      summarySheet['!cols'] = computeColumnWidths(summaryRows, ['Metric', 'Value']);
      XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

      const resolvedPath = path.resolve(process.cwd(), this.outputFile);
      XLSX.writeFile(workbook, resolvedPath);
      console.log(
        `\n[ExcelReporter] Exported ${total} test result(s) and ${workingRows.length} working API endpoint(s) to ${resolvedPath}`
      );
    } catch (error) {
      console.error('[ExcelReporter] Failed to write Excel report:', error);
    }
  }
}

export default ExcelReporter;
