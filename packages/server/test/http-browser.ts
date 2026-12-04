import { expect } from "bun:test";
import type { CritiqsHandler } from "../src/http/index.ts";
import type { MailMessage } from "../src/signin.ts";

// A browser using Critiqs's HTTP server, for tests of the server on SQLite and on Postgres.

export const SITE = "http://localhost:3000";

/** A browser on the site: keeps cookies, and sends API calls as the component does. */
export function browser(handler: CritiqsHandler) {
  const jar = new Map<string, string>();
  const request = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size > 0) headers.set("Cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    const response = await handler.fetch(new Request(`${SITE}${path}`, { ...init, headers }));
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, value] = pair!.split("=");
      if (value === "") jar.delete(name!);
      else jar.set(name!, value!);
    }
    return response;
  };
  const form = (path: string, fields: Record<string, string>) =>
    request(path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  const api = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await request(`/critiqs/api/${name}`, {
      method: "POST",
      headers: { "X-Critiqs-Request": "1", "Content-Type": "application/json", Origin: SITE },
      body: JSON.stringify(args),
    });
    return { status: response.status, body: (await response.json()) as { value?: any; error?: { code: string; message: string } } };
  };
  return { request, form, api, jar };
}

export async function signIn(handler: CritiqsHandler, sent: MailMessage[], email: string, name: string) {
  const b = browser(handler);
  const start = await b.request("/critiqs/auth/start?state=nonce-1");
  const key = /name="key" value="([^"]+)"/.exec(await start.text())![1]!;
  await b.form("/critiqs/auth/email", { key, email });
  const code = /(\d{6})/.exec(sent.at(-1)!.subject)![1]!;
  const checked = await b.form("/critiqs/auth/code", { key, code });
  const page = await checked.text();
  const done = page.includes('name="name"') ? await (await b.form("/critiqs/auth/name", { key, name })).text() : page;
  expect(done).toContain('"type":"critiqs:sign-in","state":"nonce-1"');
  return b;
}
