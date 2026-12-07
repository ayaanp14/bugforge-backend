/**
 * Amazon SES (v2 API, ap-south-1) — the API's primary mail provider since
 * 2026-12-08, the owner's call once production access was granted (case
 * 179624521100541: 50,000 a day at 14 a second, against Brevo's free 300 a
 * day). Brevo stays behind it as the second road (lib/mail.ts).
 *
 * Credentials come from the SDK's default chain, as for Polly (lib/polly.ts):
 * on EC2 the instance role `codekairo-ec2-ssm`, which carries `ses:SendEmail`
 * for the codekairo.com identity (the container reaches IMDS because the hop
 * limit is 2); locally an `aws login` profile or the AWS_* variables. No key
 * is kept in the API's env.
 *
 * On by default in production only (`SES=off` turns it off there; `SES=on`
 * turns it on elsewhere): a developer's machine with an AWS profile must not
 * start mailing real addresses because it happens to be signed in.
 *
 * The account's default configuration set (`my-first-configuration-set`)
 * reports bounces and complaints to the `ses-bounces-complaints` SNS topic,
 * and SES's account-level suppression list keeps a bounced or complaining
 * address from being mailed again — nothing here has to.
 */
import { SESv2Client, SendEmailCommand, type SendEmailCommandInput } from "@aws-sdk/client-sesv2";
import type { Envelope } from "./mail.js";

const SEND_TIMEOUT_MS = 10_000;

export function sesConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env["SES"];
  if (flag === "off") return false;
  return flag === "on" || env["NODE_ENV"] === "production";
}

/** SES tag names and values allow letters, digits, `_` and `-` only. */
function tagValue(s: string): string {
  return s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256) || "none";
}

/** A display name is ours, but one with a quote or backslash would break the From header. */
function displayName(s: string): string {
  return s.replace(/["\\\r\n]/g, "");
}

/**
 * The request for one message, pure so its shape is pinned without AWS
 * (mail.test.ts). Tags become `category` (the first — "otp", "reminder") and
 * `detail` (the second — the purpose or the reminder's kind), which is how
 * the SES event stream and the SNS notices can be filtered.
 */
export function sesRequest(mail: Envelope): SendEmailCommandInput {
  const headers = Object.entries(mail.headers ?? {}).map(([Name, Value]) => ({ Name, Value }));
  const [category, detail] = mail.tags ?? [];
  return {
    FromEmailAddress: `"${displayName(mail.fromName)}" <${mail.fromEmail}>`,
    Destination: { ToAddresses: [mail.to] },
    ReplyToAddresses: [mail.replyTo],
    Content: {
      Simple: {
        Subject: { Data: mail.subject, Charset: "UTF-8" },
        Body: {
          Html: { Data: mail.html, Charset: "UTF-8" },
          Text: { Data: mail.text, Charset: "UTF-8" },
        },
        ...(headers.length ? { Headers: headers } : {}),
      },
    },
    ...(category
      ? { EmailTags: [{ Name: "category", Value: tagValue(category) }, ...(detail ? [{ Name: "detail", Value: tagValue(detail) }] : [])] }
      : {}),
  };
}

let client: SESv2Client | null = null;
const sesClient = (env: NodeJS.ProcessEnv) =>
  (client ??= new SESv2Client({ region: env["SES_REGION"] || "ap-south-1", maxAttempts: 2 }));

/**
 * Hand one message to SES. Resolves true when it was accepted; never throws
 * and never tells the caller why (lib/mail.ts says why that matters). The
 * reason goes to the log, without the recipient.
 */
export async function sendViaSes(mail: Envelope, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!sesConfigured(env)) return false;
  try {
    await sesClient(env).send(new SendEmailCommand(sesRequest(mail)), { abortSignal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    return true;
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ses] send failed for "${mail.subject}": ${e?.name ?? "Error"}: ${e?.message ?? String(err)}`);
    return false;
  }
}
