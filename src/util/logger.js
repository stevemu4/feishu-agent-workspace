import pino from 'pino';

// The Feishu SDK is built on axios. An axios error carries `config.headers`
// (including `Authorization: Bearer <tenant token>`) and the raw request, and
// pino's default `err` serializer copies every enumerable field into the log.
// That is how bearer tokens ended up in logs/contract-bot.out.log.
// Log a fixed, small shape instead and scrub anything token-like from strings.
export function redactSensitiveText(value) {
  let text = String(value ?? '');
  for (const [key, secret] of Object.entries(process.env)) {
    if (/(?:SECRET|TOKEN|PASSWORD|API_KEY|APP_KEY)/i.test(key) && secret && secret.length >= 6) text = text.split(secret).join('[REDACTED]');
  }
  return text
    .replace(/(Authorization\s*[:=]\s*['"]?Bearer\s+)[^\s'",}\]]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[^\s'",}\]]+/gi, '$1[REDACTED]')
    .replace(
      /((?:app_secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|tenant_access_token|token)\s*["']?\s*[:=]\s*['"]?)[^'",}\s&]+/gi,
      '$1[REDACTED]'
    );
}

export function serializeError(error, depth = 0) {
  if (!error || typeof error !== 'object') {
    return { message: redactSensitiveText(error) };
  }
  const safe = {
    type: redactSensitiveText(error.name || error.constructor?.name || 'Error'),
    message: redactSensitiveText(error.message).slice(0, 1200)
  };
  if (error.code) safe.code = redactSensitiveText(error.code);
  const status = error.status ?? error.response?.status;
  if (typeof status === 'number') safe.status = status;
  // Feishu business errors are useful and contain no credentials.
  const feishu = error.response?.data;
  if (feishu && typeof feishu === 'object') {
    if (typeof feishu.code === 'number') safe.feishuCode = feishu.code;
    if (feishu.msg) safe.feishuMsg = redactSensitiveText(feishu.msg).slice(0, 300);
  }
  if (error.stack) safe.stack = redactSensitiveText(error.stack).slice(0, 4000);
  if (error.cause && depth < 2) safe.cause = serializeError(error.cause, depth + 1);
  return safe;
}

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  serializers: { err: serializeError, error: serializeError },
  // Second line of defence for objects logged outside `err`.
  redact: {
    paths: [
      'headers.Authorization',
      'headers.authorization',
      '*.headers.Authorization',
      '*.headers.authorization',
      'config.headers',
      '*.config.headers',
      'appSecret',
      'apiKey',
      '*.appSecret',
      '*.apiKey'
    ],
    censor: '[REDACTED]'
  },
  transport:
    process.env.NODE_ENV === 'production'
      ? undefined
      : {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname'
          }
        }
});

export function createSafeSdkLogger(sink) {
  function format(value, depth = 0) {
    if (Array.isArray(value)) return depth < 3 ? value.slice(0, 12).map((item) => format(item, depth + 1)).join(' ') : '[nested SDK arguments]';
    return typeof value === 'object' && value !== null ? JSON.stringify(serializeError(value)) : redactSensitiveText(value).slice(0, 1600);
  }
  const emit = (level) => (...args) => sink(level, format(args).slice(0, 4000));
  return { error: emit('error'), warn: emit('warn'), info: emit('info'), debug: emit('debug'), trace: emit('trace') };
}

export const sdkLogger = createSafeSdkLogger((level, text) => logger[level]({ sdk: text }, 'Feishu SDK'));
