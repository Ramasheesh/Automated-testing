import type { APIResponse, Page, Request, Response, TestInfo } from '@playwright/test';
import type { WorkingApiRecord } from '../../excel-reporter';

export const WORKING_API_ATTACHMENT_NAME = 'working-api-records';

export interface ObservedApiCall extends WorkingApiRecord {
  timestamp: number;
  jsonBody?: unknown;
  isJsonValid: boolean;
  isFirstPartyApi: boolean;
}

function isBainzoHost(hostname: string): boolean {
  return hostname === 'bainzo.com' || hostname.endsWith('.bainzo.com');
}

function inspectPayload(
  status: number,
  contentType: string,
  bodyText: string | null
): { isJsonValid: boolean; payloadCheck: string; jsonBody?: unknown } {
  if (status === 204) {
    return { isJsonValid: true, payloadCheck: '204 No Content' };
  }

  const lowerType = contentType.toLowerCase();
  if (!lowerType.includes('application/json')) {
    return {
      isJsonValid: !lowerType.includes('text/html') || status < 400,
      payloadCheck: lowerType ? `Content-Type: ${lowerType.split(';')[0]}` : 'Non-JSON response',
    };
  }

  if (bodyText === null) {
    return {
      isJsonValid: true,
      payloadCheck: 'JSON header verified (body unavailable during redirect)',
    };
  }

  const trimmed = bodyText.trim();
  if (!trimmed) {
    return {
      isJsonValid: true,
      payloadCheck: 'JSON header with empty body',
    };
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return {
        isJsonValid: true,
        payloadCheck: `Valid JSON array (length: ${parsed.length})`,
        jsonBody: parsed,
      };
    }
    if (parsed && typeof parsed === 'object') {
      const keys = Object.keys(parsed as Record<string, unknown>).slice(0, 5);
      return {
        isJsonValid: true,
        payloadCheck: keys.length
          ? `Valid JSON object (keys: ${keys.join(', ')})`
          : 'Valid empty JSON object',
        jsonBody: parsed,
      };
    }
    return {
      isJsonValid: true,
      payloadCheck: `Valid JSON (${typeof parsed})`,
      jsonBody: parsed,
    };
  } catch {
    return {
      isJsonValid: false,
      payloadCheck: 'Malformed JSON payload',
    };
  }
}

export class ApiObserver {
  private readonly page: Page;
  private readonly requestStarts = new WeakMap<Request, number>();
  private readonly pendingReads: Promise<void>[] = [];
  private readonly records: ObservedApiCall[] = [];
  private readonly failedRequests: Array<{ method: string; url: string; reason: string }> = [];
  private latestAccessToken: string | null = null;
  private attached = false;

  constructor(page: Page) {
    this.page = page;
  }

  start(): void {
    if (this.attached) {
      return;
    }
    this.attached = true;

    this.page.on('request', this.handleRequest);
    this.page.on('response', this.handleResponse);
    this.page.on('requestfailed', this.handleRequestFailed);
  }

  stop(): void {
    if (!this.attached) {
      return;
    }
    this.attached = false;
    this.page.off('request', this.handleRequest);
    this.page.off('response', this.handleResponse);
    this.page.off('requestfailed', this.handleRequestFailed);
  }

  private handleRequest = (request: Request): void => {
    this.requestStarts.set(request, performance.now());
  };

  private handleRequestFailed = (request: Request): void => {
    try {
      const parsedUrl = new URL(request.url());
      if (!isBainzoHost(parsedUrl.hostname)) {
        return;
      }
      const resourceType = request.resourceType();
      const failureReason = request.failure()?.errorText || 'Request failed';
      // Chromium emits net::ERR_ABORTED when a redirect/navigation intentionally cancels an in-flight fetch
      if (
        failureReason !== 'net::ERR_ABORTED' &&
        (resourceType === 'xhr' || resourceType === 'fetch') &&
        !parsedUrl.pathname.includes('/cdn-cgi/')
      ) {
        this.failedRequests.push({
          method: request.method(),
          url: request.url(),
          reason: failureReason,
        });
      }
    } catch {
      // Ignore unparseable URLs
    }
  };

  private handleResponse = (response: Response): void => {
    const request = response.request();
    const resourceType = request.resourceType();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(response.url());
    } catch {
      return;
    }

    if (!isBainzoHost(parsedUrl.hostname)) {
      return;
    }

    const isApiLike =
      resourceType === 'xhr' ||
      resourceType === 'fetch' ||
      parsedUrl.pathname.startsWith('/customer') ||
      parsedUrl.pathname.startsWith('/api');

    if (!isApiLike || parsedUrl.pathname.includes('/cdn-cgi/')) {
      return;
    }

    const startMs = this.requestStarts.get(request);
    const measuredLatencyMs =
      startMs !== undefined ? Math.max(1, performance.now() - startMs) : 0;

    const task = (async () => {
      const status = response.status();
      const contentType = response.headers()['content-type'] || '';
      let bodyText: string | null = null;
      try {
        bodyText = await response.text();
      } catch {
        bodyText = null;
      }

      const timing = request.timing();
      const timingLatency =
        timing && timing.responseEnd > 0 && timing.requestStart >= 0
          ? timing.responseEnd - timing.requestStart
          : timing && timing.responseStart > 0 && timing.requestStart >= 0
            ? timing.responseStart - timing.requestStart
            : measuredLatencyMs;

      const latencyMs = Number(Math.max(1, timingLatency || measuredLatencyMs).toFixed(1));
      const { isJsonValid, payloadCheck, jsonBody } = inspectPayload(
        status,
        contentType,
        bodyText
      );

      const isHealthy2xx = status >= 200 && status < 300 && isJsonValid;
      const isExpectedUnauthRefresh =
        status === 401 && parsedUrl.pathname.endsWith('/customer/auth/refresh');

      if (
        isHealthy2xx &&
        (parsedUrl.pathname.endsWith('/customer/auth/exchange') ||
          parsedUrl.pathname.endsWith('/customer/auth/refresh')) &&
        jsonBody &&
        typeof (jsonBody as { accessToken?: unknown }).accessToken === 'string'
      ) {
        this.latestAccessToken = (jsonBody as { accessToken: string }).accessToken;
      }

      this.records.push({
        method: request.method().toUpperCase(),
        endpoint: `${parsedUrl.hostname}${parsedUrl.pathname}`,
        url: response.url(),
        status,
        latencyMs,
        contentType: contentType || 'unknown',
        payloadCheck,
        workingSmoothly: isHealthy2xx,
        notes: isExpectedUnauthRefresh
          ? 'Expected unauthenticated session probe (NO_REFRESH_TOKEN)'
          : status >= 500
            ? `Unexpected server error (${status})`
            : undefined,
        timestamp: Date.now(),
        jsonBody,
        isJsonValid,
        isFirstPartyApi: true,
      });
    })();

    this.pendingReads.push(task);
  };

  /**
   * Records a direct APIRequestContext call (e.g., page.request.get/post) into the same
   * Excel reporting pipeline.
   */
  async recordDirectApiResponse(
    method: string,
    url: string,
    response: APIResponse,
    latencyMs: number,
    options: { workingSmoothly?: boolean; notes?: string } = {}
  ): Promise<ObservedApiCall> {
    const parsedUrl = new URL(url);
    const status = response.status();
    const contentType = response.headers()['content-type'] || '';
    const bodyText = await response.text().catch(() => null);
    const { isJsonValid, payloadCheck, jsonBody } = inspectPayload(status, contentType, bodyText);

    const record: ObservedApiCall = {
      method: method.toUpperCase(),
      endpoint: `${parsedUrl.hostname}${parsedUrl.pathname}`,
      url,
      status,
      latencyMs: Number(Math.max(1, latencyMs).toFixed(1)),
      contentType: contentType || 'unknown',
      payloadCheck,
      workingSmoothly:
        options.workingSmoothly ?? (status >= 200 && status < 300 && isJsonValid),
      notes: options.notes,
      timestamp: Date.now(),
      jsonBody,
      isJsonValid,
      isFirstPartyApi: isBainzoHost(parsedUrl.hostname),
    };

    this.records.push(record);
    return record;
  }

  async flush(): Promise<void> {
    if (this.pendingReads.length > 0) {
      await Promise.allSettled([...this.pendingReads]);
    }
  }

  getRecords(): ObservedApiCall[] {
    return [...this.records];
  }

  getSmoothRecords(): ObservedApiCall[] {
    return this.records.filter((r) => r.workingSmoothly);
  }

  getServerErrors(): ObservedApiCall[] {
    return this.records.filter((r) => r.status >= 500);
  }

  getFailedRequests(): Array<{ method: string; url: string; reason: string }> {
    return [...this.failedRequests];
  }

  getLatestAccessToken(): string | null {
    return this.latestAccessToken;
  }

  clear(): void {
    this.records.length = 0;
    this.failedRequests.length = 0;
    this.pendingReads.length = 0;
  }

  async resetForTest(): Promise<void> {
    await this.flush();
    this.clear();
  }

  async exportToTestInfo(testInfo: TestInfo): Promise<void> {
    await this.flush();
    if (this.records.length === 0) {
      return;
    }

    const serializable: WorkingApiRecord[] = this.records.map((r) => ({
      method: r.method,
      endpoint: r.endpoint,
      url: r.url,
      status: r.status,
      latencyMs: r.latencyMs,
      contentType: r.contentType,
      payloadCheck: r.payloadCheck,
      workingSmoothly: r.workingSmoothly,
      notes: r.notes,
    }));

    await testInfo.attach(WORKING_API_ATTACHMENT_NAME, {
      body: Buffer.from(JSON.stringify(serializable), 'utf8'),
      contentType: 'application/json',
    });

    const smooth = this.getSmoothRecords();
    if (smooth.length > 0) {
      const avg = (smooth.reduce((s, r) => s + r.latencyMs, 0) / smooth.length).toFixed(0);
      const max = Math.max(...smooth.map((r) => r.latencyMs)).toFixed(0);
      testInfo.annotations.push({
        type: 'notes',
        description: `Smooth APIs: ${smooth.length} call(s), avg ${avg}ms, max ${max}ms`,
      });
    }
  }
}
