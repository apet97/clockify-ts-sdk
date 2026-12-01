import { getRequestIdFromError } from "./composed-fetch.js";
import type { RawResponse } from "./src/core/index.js";

export interface WithResponseResult<T> {
    data: T;
    response: RawResponse;
    headers: RawResponse["headers"];
    requestId: string | undefined;
    status: number;
}

export interface ResponseAwarePromise<T> extends PromiseLike<T> {
    withRawResponse(): Promise<{ readonly data: T; readonly rawResponse: RawResponse }>;
}

export async function withResponse<T>(
    promise: ResponseAwarePromise<T>,
): Promise<WithResponseResult<T>> {
    const { data, rawResponse } = await promise.withRawResponse();
    const requestId = getRequestIdFromError({ rawResponse });
    return {
        data,
        response: rawResponse,
        headers: rawResponse.headers,
        requestId,
        status: rawResponse.status,
    };
}
