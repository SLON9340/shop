/** Ошибка с HTTP-статусом и машинным кодом; текст показывается пользователю. */
export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
