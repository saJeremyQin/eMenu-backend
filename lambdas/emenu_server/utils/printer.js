/**
 * Printer settings for a restaurant: defaults and validation.
 *
 * The owner sets them in the admin portal; each waiter's app reads them from getRestaurant and
 * prints raw ESC/POS straight to host:port over the restaurant's Wi-Fi. The backend only stores
 * the address and never connects to it.
 */

export const PRINTER_DEFAULTS = Object.freeze({ host: null, port: 9100, paperWidth: 80 });
export const PAPER_WIDTHS = Object.freeze([58, 80]);

// Four numbers 0-255 without leading zeros (so 192.168.001.050 is refused, not misread).
const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`);

export function isValidIpv4(value) {
  return typeof value === 'string' && IPV4.test(value);
}

/** Stored settings (possibly missing or partly set) with the defaults filled in. */
export function withPrinterDefaults(printer) {
  return {
    host: printer?.host || PRINTER_DEFAULTS.host,
    port: printer?.port ?? PRINTER_DEFAULTS.port,
    paperWidth: printer?.paperWidth ?? PRINTER_DEFAULTS.paperWidth,
  };
}

/**
 * Merge an update into the current settings and validate the result.
 * A field left out (undefined) keeps its current value; null resets it (host null = no printer).
 * Throws INVALID_PRINTER_HOST, INVALID_PRINTER_PORT or INVALID_PAPER_WIDTH.
 */
export function mergePrinterSettings(current, input = {}) {
  const next = withPrinterDefaults(current);

  if (input.host !== undefined) {
    const host = typeof input.host === 'string' ? input.host.trim() : input.host;
    if (host === null || host === '') {
      next.host = null;
    } else if (isValidIpv4(host)) {
      next.host = host;
    } else {
      throw new Error("INVALID_PRINTER_HOST: Enter the printer's IPv4 address, like 192.168.1.50.");
    }
  }

  if (input.port !== undefined) {
    const port = input.port === null ? PRINTER_DEFAULTS.port : input.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('INVALID_PRINTER_PORT: The port must be a whole number from 1 to 65535 (usually 9100).');
    }
    next.port = port;
  }

  if (input.paperWidth !== undefined) {
    const width = input.paperWidth === null ? PRINTER_DEFAULTS.paperWidth : input.paperWidth;
    if (!PAPER_WIDTHS.includes(width)) {
      throw new Error('INVALID_PAPER_WIDTH: Paper width must be 58 or 80 (mm).');
    }
    next.paperWidth = width;
  }

  return next;
}
