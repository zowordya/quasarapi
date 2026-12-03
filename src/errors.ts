/**
 * Единый формат ошибок — как в OpenAI API:
 *   { "error": { "message": "...", "type": "...", "code": "...", "param": null } }
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = "error",
    public readonly type: string = status >= 500 ? "server_error" : "invalid_request_error",
    public readonly param: string | null = null,
  ) {
    super(message);
  }

  toBody() {
    return { error: { message: this.message, type: this.type, code: this.code, param: this.param } };
  }

  static badRequest(message: string, param?: string): ApiError {
    return new ApiError(400, message, "invalid_request", "invalid_request_error", param ?? null);
  }

  static unauthorized(message = "Invalid API key"): ApiError {
    return new ApiError(401, message, "invalid_api_key", "authentication_error");
  }

  static notFound(message = "Not found"): ApiError {
    return new ApiError(404, message, "not_found", "invalid_request_error");
  }

  static modelNotFound(model: string, status = 404): ApiError {
    return new ApiError(status, `The model \`${model}\` does not exist or no channel is configured for it.`, "model_not_found", "invalid_request_error", "model");
  }

  static insufficientQuota(message: string): ApiError {
    return new ApiError(402, message, "insufficient_quota", "insufficient_quota");
  }

  static upstream(message: string, status = 502): ApiError {
    return new ApiError(status, message, "upstream_error", "api_error");
  }
}
