import { Logging } from "@google-cloud/logging";

let loggingClient;

export async function logExternalApiCall(
  { service, operation, outcome, statusCode, durationMs, requestId },
  { loggingClient: injectedLoggingClient } = {},
) {
  try {
    // Reuse one Google Cloud client per process unless a test or caller injects a
    // client. Injection keeps the function deterministic and avoids real writes in
    // unit tests.
    const client = injectedLoggingClient || (loggingClient ||= new Logging());
    // A dedicated log name allows external API latency and failures to be queried
    // independently from ordinary application request logs.
    const log = client.log("external-api-requests");
    // Keep the payload structured so Cloud Logging can filter by service,
    // operation, outcome, status, duration, and request correlation ID.
    const payload = {
      event: "external_api_call",
      service,
      operation,
      outcome,
      durationMs,
      ...(statusCode === undefined ? {} : { statusCode }),
      ...(requestId ? { requestId } : {}),
    };
    // Mark unsuccessful calls as errors so alerting and dashboards can distinguish
    // them from successful dependency calls without parsing message text.
    const entry = log.entry(
      {
        resource: { type: "global" },
        severity: outcome === "success" ? "INFO" : "ERROR",
      },
      payload,
    );
    // Await the write so callers know whether the logging client accepted the
    // event before the operation completes.
    await log.write(entry);
  } catch (error) {
    // Observability must never take down an API request; emit a redacted local
    // diagnostic containing only the error type, not credentials or payload data.
    console.error(
      JSON.stringify({
        event: "cloud_logging_write_failed",
        errorType: error?.name || "Error",
      }),
    );
  }
}
// Sends structured application events and errors to cloud logging.
