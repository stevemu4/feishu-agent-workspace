export async function withRetry(fn, { retries = 2, baseDelayMs = 500, shouldRetry = () => true } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= retries || !shouldRetry(error)) break;
      const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

export function isRetriableHttpError(error) {
  const status = error?.status || error?.response?.status;
  return !status || status === 429 || status >= 500;
}
