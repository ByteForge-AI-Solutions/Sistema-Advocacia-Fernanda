/**
 * Meta Pixel (v14), só na página pública /f/[slug]. A CSP libera connect.facebook.net e
 * www.facebook.com apenas nessa rota (next.config.ts); o CRM continua sem script de terceiros.
 * O evento "Lead" usa o MESMO event_id da Conversions API, para a Meta deduplicar.
 */

type Fbq = ((...args: unknown[]) => void) & { queue?: unknown[]; loaded?: boolean; version?: string; push?: unknown };

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

export function carregarPixel(pixelId: string): void {
  if (typeof window === "undefined" || !/^[0-9]{5,20}$/.test(pixelId) || window.fbq) return;
  const fila: unknown[] = [];
  const fbq: Fbq = (...args: unknown[]) => {
    fila.push(args);
  };
  fbq.queue = fila;
  fbq.loaded = true;
  fbq.version = "2.0";
  fbq.push = fbq;
  window.fbq = fbq;
  window._fbq = fbq;
  const s = document.createElement("script");
  s.async = true;
  s.src = "https://connect.facebook.net/en_US/fbevents.js";
  document.head.appendChild(s);
  fbq("init", pixelId);
  fbq("track", "PageView");
}

export function rastrearLead(eventId: string): void {
  if (typeof window !== "undefined" && window.fbq && /^formlead_[0-9a-f]{32}$/.test(eventId)) {
    window.fbq("track", "Lead", {}, { eventID: eventId });
  }
}

/** Cookie _fbp (criado pelo Pixel), repassado à CAPI para casar navegador e servidor. */
export function lerFbp(): string | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(/(?:^|;\s*)_fbp=(fb\.[0-9]\.[0-9]{10,16}\.[0-9]{5,25})/);
  return m ? m[1] : null;
}
