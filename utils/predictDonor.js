export async function predictDonorStatus(donorId) {
  const response = await fetch('/api/ml/predict-donor', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ donorId }),
    cache: 'no-store',
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Retrospective ML assessment failed with HTTP ${response.status}`);
  }

  return payload.prediction;
}
