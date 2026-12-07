const BROWSERS = ["Chrome", "Safari", "Firefox", "Edge", "Opera", "Samsung Internet"] as const;
const SYSTEMS = ["iPhone", "iPad", "Android", "Windows", "Mac", "ChromeOS", "Linux"] as const;

type Browser = (typeof BROWSERS)[number];
type System = (typeof SYSTEMS)[number];

export type Device = { browser: Browser | null; os: System | null };

function browserOf(ua: string): Browser | null {
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Edg(A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|OPT\//.test(ua)) return "Opera";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Version\/.*Safari\//.test(ua)) return "Safari";
  return null;
}

function systemOf(ua: string, touchPoints: number): System | null {
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Linux/.test(ua)) return "Linux";
  return null;
}

export function detectDevice(): Device {
  const ua = navigator.userAgent;
  return { browser: browserOf(ua), os: systemOf(ua, navigator.maxTouchPoints ?? 0) };
}

export function parseDevice(value: unknown): Device | null {
  if (typeof value !== "object" || value === null) return null;
  const { browser, os } = value as Record<string, unknown>;
  const device: Device = {
    browser: BROWSERS.find((name) => name === browser) ?? null,
    os: SYSTEMS.find((name) => name === os) ?? null,
  };
  return device.browser || device.os ? device : null;
}

export function deviceLabel(device: Device | null): string | null {
  if (!device) return null;
  if (device.browser && device.os) return `${device.browser} on ${device.os}`;
  return device.browser ?? device.os;
}
