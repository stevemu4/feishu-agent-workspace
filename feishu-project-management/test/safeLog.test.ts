import assert from "node:assert/strict";
import test from "node:test";
import { safeError } from "../src/core/safeLog.ts";

test("safeError keeps diagnostics but drops bearer tokens and request headers", () => {
  const error = Object.assign(new Error("Request failed with status code 400"), {
    name: "AxiosError",
    code: "ERR_BAD_REQUEST",
    config: {
      url: "https://open.feishu.cn/open-apis/bitable/v1/apps?access_token=abcdef1234567890abcdef",
      headers: { Authorization: "Bearer t-g1049Exampled682emnopqrstuvwx" }
    },
    response: { status: 400, data: { code: 1254045, msg: "FieldNameNotFound" } }
  });
  const output = safeError(error);
  assert.doesNotMatch(output, /t-g1049/);
  assert.doesNotMatch(output, /abcdef1234567890/);
  assert.match(output, /feishuCode=1254045/);
  assert.match(output, /status=400/);
});
