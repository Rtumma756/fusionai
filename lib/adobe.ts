/**
 * Adobe PDF Services — OPTIONAL fallback for PDFs the browser parsers
 * cannot handle (scanned pages, legacy/odd files). Server-only.
 *
 * Free tier: 500 Document Transactions/month, no card. The route only
 * runs when PDF_SERVICES_CLIENT_ID + PDF_SERVICES_CLIENT_SECRET are set
 * in Vercel env; with them absent it 503s and the app works fine.
 *
 * Hard cap in code: this module refuses once 500 successful extractions
 * have run in the current calendar month. The counter is in-memory, so
 * it resets on a cold start — the client also keeps a per-browser
 * monthly counter (lib/docs/adobe-usage.ts), and Adobe enforces the
 * account-level 500/month itself. Together they stop runaway use.
 *
 * Flow (Adobe PDF Services REST API):
 *   1. OAuth client-credentials token
 *   2. Create an asset, PUT the file bytes to its upload URI
 *   3. POST /operation/extractpdf, poll the Location URL until done
 *   4. Download the result zip, read structuredData.json, join its
 *      text elements in document order.
 */

import "server-only";

import JSZip from "jszip";

export const ADOBE_MONTHLY_CAP = 500;

interface AdobeUsage {
  month: string;
  count: number;
}

const usage: AdobeUsage = { month: "", count: 0 };

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export class AdobeNotConfiguredError extends Error {
  constructor() {
    super(
      "Adobe PDF Services is not configured. Set PDF_SERVICES_CLIENT_ID and PDF_SERVICES_CLIENT_SECRET in Vercel env vars to enable the scanned-PDF fallback.",
    );
    this.name = "AdobeNotConfiguredError";
  }
}

export class AdobeCapReachedError extends Error {
  constructor() {
    super(
      `The Adobe PDF Services fallback has reached its monthly cap (${ADOBE_MONTHLY_CAP} extractions/month).`,
    );
    this.name = "AdobeCapReachedError";
  }
}

function checkCap(): void {
  const month = currentMonth();
  if (usage.month !== month) {
    usage.month = month;
    usage.count = 0;
  }
  if (usage.count >= ADOBE_MONTHLY_CAP) {
    throw new AdobeCapReachedError();
  }
}

async function getAccessToken(
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const res = await fetch("https://pdf-services.adobe.io/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!res.ok) {
    throw new Error(`Adobe token request failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error("Adobe token response had no access token.");
  }
  return data.access_token;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extract text from a PDF via Adobe PDF Services. Returns the plain text
 * in document order. Throws AdobeNotConfiguredError / AdobeCapReachedError
 * or a plain Error describing the failure.
 */
export async function extractPdfTextWithAdobe(
  file: ArrayBuffer,
  fileName: string,
): Promise<string> {
  const clientId = process.env.PDF_SERVICES_CLIENT_ID;
  const clientSecret = process.env.PDF_SERVICES_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new AdobeNotConfiguredError();
  }
  checkCap();

  const token = await getAccessToken(clientId, clientSecret);
  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "X-API-Key": clientId,
  };

  // 1. Create the asset.
  const assetRes = await fetch("https://pdf-services.adobe.io/assets", {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ mediaType: "application/pdf" }),
  });
  if (!assetRes.ok) {
    throw new Error(`Adobe asset creation failed (HTTP ${assetRes.status}).`);
  }
  const asset = (await assetRes.json()) as {
    assetID?: string;
    uploadUri?: string;
  };
  if (!asset.assetID || !asset.uploadUri) {
    throw new Error("Adobe asset response was missing assetID/uploadUri.");
  }

  // 2. Upload the file bytes.
  const uploadRes = await fetch(asset.uploadUri, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
  if (!uploadRes.ok) {
    throw new Error(`Adobe asset upload failed (HTTP ${uploadRes.status}).`);
  }

  // 3. Start the extract operation.
  const opRes = await fetch(
    "https://pdf-services.adobe.io/operation/extractpdf",
    {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ assetID: asset.assetID }),
    },
  );
  if (opRes.status !== 202) {
    throw new Error(
      `Adobe extract operation failed (HTTP ${opRes.status}).`,
    );
  }
  const pollUrl = opRes.headers.get("location");
  if (!pollUrl) {
    throw new Error("Adobe extract operation returned no polling URL.");
  }

  // 4. Poll until the result zip is ready (max ~50s).
  let zipBytes: ArrayBuffer | null = null;
  for (let attempt = 0; attempt < 25; attempt++) {
    const pollRes = await fetch(pollUrl, { headers: authHeaders });
    if (pollRes.status === 200) {
      zipBytes = await pollRes.arrayBuffer();
      break;
    }
    if (pollRes.status !== 202) {
      throw new Error(
        `Adobe extract polling failed (HTTP ${pollRes.status}).`,
      );
    }
    const retryAfter = Number(pollRes.headers.get("retry-after") ?? "2");
    await sleep((Number.isFinite(retryAfter) ? retryAfter : 2) * 1000);
  }
  if (!zipBytes) {
    throw new Error("Adobe extract timed out — try again in a moment.");
  }

  // 5. Read structuredData.json from the result zip.
  const zip = await JSZip.loadAsync(zipBytes);
  const jsonFile = zip.file("structuredData.json");
  if (!jsonFile) {
    throw new Error("Adobe extract result had no structuredData.json.");
  }
  const json = JSON.parse(await jsonFile.async("string")) as {
    elements?: { Text?: string }[];
  };
  const text = (json.elements ?? [])
    .map((el) => el.Text ?? "")
    .filter((t) => t.trim().length > 0)
    .join("\n");
  if (!text.trim()) {
    throw new Error("Adobe extract returned no text for this file.");
  }

  usage.count += 1;
  return text;
}
