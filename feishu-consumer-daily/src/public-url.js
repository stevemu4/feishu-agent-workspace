const SENSITIVE_QUERY = /^(?:token|(?:access|refresh|xsec|appmsg)[_-]?token|auth(?:orization)?|(?:api|access|secret)[_-]?key|key|sign|signature|ticket|pass_ticket|session(?:id)?|sid|uin|code|appmsg_token|exportkey|utm_\w+)$/i;
// Evidence URLs are published into Feishu reports; drop access parameters.
export function publishableUrl(value) {
  try {
    const url = new URL(value);
    url.username = ''; url.password = '';
    for (const key of [...url.searchParams.keys()]) if (SENSITIVE_QUERY.test(key)) url.searchParams.delete(key);
    url.hash = '';
    return url.href;
  } catch { return value; }
}

