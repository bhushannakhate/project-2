// GA4 accepts server-side events through this Measurement Protocol endpoint.
const MEASUREMENT_PROTOCOL_URL = "https://www.google-analytics.com/mp/collect";
// GA4 client IDs use the browser's numeric pair format; rejecting other values
// prevents malformed or accidentally identifying data from being sent.
const CLIENT_ID_PATTERN = /^\d{1,20}\.\d{1,20}$/;
// Event names are constrained to the documented lowercase GA4 naming format.
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

function logDeliveryIssue(reason, details = {}) {
  // Delivery failures are logged locally but never allowed to break the user's
  // primary request, because analytics is an optional observability feature.
  console.warn(
    JSON.stringify({
      event: "ga4_measurement_protocol_delivery_issue",
      reason,
      ...details,
    }),
  );
}

export async function sendAnalyticsEvent(
  config,
  { clientId, sessionId } = {},
  eventName,
  params,
  { fetchImpl = fetch } = {},
) {
  // Analytics is disabled when neither GA4 setting is present, which keeps local
  // development and automated tests independent of an external analytics account.
  if (!config.ga4MeasurementId && !config.ga4ApiSecret) return false;
  // A partially configured integration cannot authenticate successfully, so it is
  // reported and skipped instead of sending an incomplete request.
  if (!config.ga4MeasurementId || !config.ga4ApiSecret) {
    logDeliveryIssue("incomplete_configuration");
    return false;
  }
  if (!CLIENT_ID_PATTERN.test(clientId || "")) {
    logDeliveryIssue("missing_or_invalid_client_id");
    return false;
  }
  if (!EVENT_NAME_PATTERN.test(eventName || "")) {
    throw new TypeError(
      "GA4 event names must use lowercase letters and underscores.",
    );
  }

  // Keep credentials in the query string required by GA4, while keeping them out
  // of the JSON event payload and out of application logs.
  const query = new URLSearchParams({
    measurement_id: config.ga4MeasurementId,
    api_secret: config.ga4ApiSecret,
  });
  // Copy caller parameters so adding the optional session ID does not mutate the
  // object owned by the controller that is still handling the request.
  const eventParams = { ...params };
  if (/^\d{1,16}$/.test(sessionId || "")) {
    const numericSessionId = Number(sessionId);
    if (Number.isSafeInteger(numericSessionId)) {
      eventParams.session_id = numericSessionId;
    }
  }

  try {
    // The timeout bounds the analytics dependency's impact on backend latency.
    const response = await fetchImpl(`${MEASUREMENT_PROTOCOL_URL}?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        events: [{ name: eventName, params: eventParams }],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    // GA4 may reject the event with an HTTP error; return false so callers can
    // continue their business operation without treating telemetry as required.
    if (!response.ok) {
      logDeliveryIssue("http_error", { statusCode: response.status });
      return false;
    }
    return true;
  } catch (error) {
    // Network, DNS, and timeout failures are recorded without exposing request
    // contents or credentials in logs.
    logDeliveryIssue("request_failed", {
      errorType: error?.name || "Error",
    });
    return false;
  }
}
// Persists and queries server-side analytics events for product observability.
