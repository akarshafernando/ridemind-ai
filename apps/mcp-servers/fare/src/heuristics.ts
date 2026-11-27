import {
  AnomalyReasonCode,
  ExplainFareEstimateInput,
  ExplainFareEstimateOutput,
  ScoreFareAnomalyInput,
  ScoreFareAnomalyOutput,
} from '@ridemind/contracts';

/**
 * Deterministic stub explanation aligned with services/ml-service v0.1.0-stub.
 * Evaluates distance contribution and weekday peak-hour flag (16:00-20:00).
 */
export function explainFareEstimate(
  input: ExplainFareEstimateInput,
): ExplainFareEstimateOutput {
  const dt = new Date(input.pickup_datetime);
  const utcDay = dt.getUTCDay(); // 0=Sun, 1=Mon..5=Fri, 6=Sat
  const utcHour = dt.getUTCHours();
  const isWeekday = utcDay >= 1 && utcDay <= 5;
  const isPeakHour = isWeekday && utcHour >= 16 && utcHour < 20;

  return {
    explanation_method: 'stub_heuristic_factors',
    is_stub: true,
    currency: 'USD',
    predicted_fare: input.predicted_fare,
    factors: [
      {
        feature: 'trip_distance_miles',
        value: Number(input.trip_distance_miles.toFixed(4)),
        impact: 'positive',
        description: `Trip distance (${input.trip_distance_miles.toFixed(2)} mi) is the primary baseline fare driver.`,
      },
      {
        feature: 'is_peak_hour',
        value: isPeakHour,
        impact: isPeakHour ? 'positive' : 'neutral',
        description: isPeakHour
          ? 'Weekday peak hours (16:00-20:00 UTC) apply peak demand context.'
          : 'Outside weekday peak hours (16:00-20:00 UTC).',
      },
      {
        feature: 'passenger_count',
        value: input.passenger_count,
        impact: 'neutral',
        description: `Passenger count (${input.passenger_count}) recorded; stub baseline does not apply per-passenger surcharge.`,
      },
    ],
    limitations: [
      'Explanation uses deterministic Phase 1 stub heuristics (is_stub: true) rather than SHAP/model feature attributions.',
      'Real feature attributions and trained regression coefficients are deferred to Phase 4.',
    ],
  };
}

/**
 * Deterministic rule-based fare anomaly scoring (is_stub: true).
 */
export function scoreFareAnomaly(
  input: ScoreFareAnomalyInput,
): ScoreFareAnomalyOutput {
  const results = input.trips.map((trip) => {
    const reasonCodes: AnomalyReasonCode[] = [];
    const farePerMile = trip.fare_amount / trip.trip_distance_miles;

    if (farePerMile < 1.5) {
      reasonCodes.push('FARE_PER_MILE_LOW');
    }
    if (farePerMile > 15.0) {
      reasonCodes.push('FARE_PER_MILE_HIGH');
    }
    if (trip.fare_amount < 2.5) {
      reasonCodes.push('BELOW_BASE_MINIMUM');
    }
    if (trip.fare_amount > 250) {
      reasonCodes.push('EXTREME_FARE');
    }

    const isAnomalous = reasonCodes.length > 0;
    const anomalyScore = Math.min(1, Number((reasonCodes.length * 0.4).toFixed(2)));

    return {
      trip_id: trip.trip_id ?? null,
      anomaly_score: anomalyScore,
      is_anomalous: isAnomalous,
      reason_codes: reasonCodes,
    };
  });

  return {
    baseline_ref: 'stub_heuristic_v1',
    is_stub: true,
    currency: 'USD',
    results,
  };
}
