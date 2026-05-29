import {
  HookEventType,
  PluginContext,
  PluginHandler,
  PluginParameters,
} from '../types';
import { post, getCurrentContentPart, HttpError, TimeoutError } from '../utils';

const API_ENDPOINT = '/api/validate/request';
const DEFAULT_TIMEOUT = 5000;

interface AktoCredentials {
  apiDomain: string;
  apiKey: string;
  baseUrl?: string;
}

interface AktoScanRequest {
  path: string;
  method: string;
  requestPayload: string;
  time: string;
  source: string;
  contextSource: string;
}

interface AktoScanResponse {
  Allowed: boolean;
  Modified: boolean;
  ModifiedPayload: string;
  Reason: string;
  Metadata: {
    [key: string]: unknown;
  };
}

const createErrorResponse = (
  error: string | Error,
  verdict: boolean = true
) => ({
  error: typeof error === 'string' ? error : error.message,
  verdict,
  data: null,
  transformedData: {
    request: { json: null },
    response: { json: null },
  },
  transformed: false,
});

export const handler: PluginHandler = async (
  context: PluginContext,
  parameters: PluginParameters,
  eventType: HookEventType
) => {
  let error = null;
  let verdict = true;
  let data = null;
  const transformedData: Record<string, unknown> = {
    request: {
      json: null,
    },
    response: {
      json: null,
    },
  };
  let transformed = false;

  const credentials = parameters.credentials as unknown as
    | AktoCredentials
    | undefined;

  if (!credentials?.apiKey) {
    return createErrorResponse('Missing required credentials: apiKey');
  }

  let apiUrl: string;
  if (credentials.baseUrl) {
    apiUrl = credentials.baseUrl;
  } else if (credentials.apiDomain) {
    const domain = credentials.apiDomain
      .replace(/^https?:\/\//, '')
      .replace(/\/$/, '');
    apiUrl = `https://${domain}${API_ENDPOINT}`;
  } else {
    return createErrorResponse(
      'Missing required credentials: apiDomain or baseUrl'
    );
  }

  const { content } = getCurrentContentPart(context, eventType);

  if (!content) {
    return createErrorResponse('Request or response content is empty');
  }

  const timeout = (parameters.timeout as number) || DEFAULT_TIMEOUT;

  try {
    const requestPayload = JSON.stringify({
      body: typeof content === 'string' ? content : JSON.stringify(content),
    });
    const requestPath = context.request?.json?.path || '/v1/chat/completions';

    const requestBody: AktoScanRequest = {
      path: requestPath,
      method: 'POST',
      requestPayload,
      time: String(Date.now()),
      source: 'MIRRORING',
      contextSource: 'ENDPOINT',
    };

    const requestOptions = {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${credentials.apiKey}`,
        'User-Agent': 'portkey-ai-gateway/1.0.0',
      },
    };

    const response = await post<AktoScanResponse>(
      apiUrl,
      requestBody,
      requestOptions,
      timeout
    );

    data = response;
    verdict = !(response && response.Allowed === false);
  } catch (e) {
    if (e instanceof HttpError) {
      const status = e.response.status;
      if (status === 401 || status === 403) {
        error = `Authentication failed (${status}): Please check your API key`;
      } else if (status === 429) {
        error = 'Rate limit exceeded: Please try again later';
      } else if (status >= 500) {
        error = `Service unavailable (${status}): Akto service might be down`;
      } else {
        error = `HTTP ${status} error: ${e.response.statusText}`;
      }
    } else if (e instanceof TimeoutError) {
      error = `Request timeout after ${timeout}ms: Akto scan took too long`;
    } else {
      error =
        e instanceof Error
          ? e.message
          : 'Unknown error occurred during Akto scan';
    }

    verdict = true;
    data = null;
  }

  return {
    error,
    verdict,
    data,
    transformedData,
    transformed,
  };
};
