export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function notFound(resource = 'Recurso'): never {
  throw new ApiError(404, 'NOT_FOUND', `${resource} no encontrado.`);
}

export function expectVersion(actual: number, expected: number): void {
  if (actual !== expected)
    throw new ApiError(
      409,
      'VERSION_CONFLICT',
      'La información cambió. Actualiza la vista antes de continuar.',
    );
}
