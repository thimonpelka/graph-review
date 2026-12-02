export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

/** The request is well-formed but cannot be carried out as asked. */
export class BadRequestError extends Error {
  override name = 'BadRequestError';
}
