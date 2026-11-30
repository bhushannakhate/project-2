export function asyncHandler(handler) {
  return (request, response, next) =>
    Promise.resolve(handler(request, response, next)).catch(next);
}
// Wraps asynchronous route handlers so rejected promises reach Express error middleware.
