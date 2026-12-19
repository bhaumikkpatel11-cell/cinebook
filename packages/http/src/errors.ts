export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function badRequest(code: string, message: string, details?: unknown): AppError {
  return new AppError(400, code, message, details);
}

export function unauthorized(code: string, message: string, details?: unknown): AppError {
  return new AppError(401, code, message, details);
}

export function forbidden(code: string, message: string, details?: unknown): AppError {
  return new AppError(403, code, message, details);
}

export function notFound(code: string, message: string, details?: unknown): AppError {
  return new AppError(404, code, message, details);
}

export function conflict(code: string, message: string, details?: unknown): AppError {
  return new AppError(409, code, message, details);
}

export function unprocessable(code: string, message: string, details?: unknown): AppError {
  return new AppError(422, code, message, details);
}

export function tooManyRequests(code: string, message: string, details?: unknown): AppError {
  return new AppError(429, code, message, details);
}

export function unavailable(code: string, message: string, details?: unknown): AppError {
  return new AppError(503, code, message, details);
}
