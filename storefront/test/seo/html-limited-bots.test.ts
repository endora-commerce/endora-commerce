import { describe, expect, it } from 'vitest';
import streaming from 'next/dist/server/lib/streaming-metadata.js';

/**
 * Who gets the metadata inside `<head>` (`htmlLimitedBots`, `next.config.js`), asked through the
 * function Next itself decides with.
 */
const { default: config } = (await import('../../next.config.js')) as { default: { htmlLimitedBots: RegExp } };
// Next keeps the pattern's source and matches it ignoring case.
const streams = (userAgent: string): boolean =>
  streaming.shouldServeStreamingMetadata(userAgent, config.htmlLimitedBots.source);

describe('metadata inside <head>', () => {
  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Googlebot-Image/1.0',
  ])('waits for Googlebot: %s', (userAgent) => {
    expect(streams(userAgent)).toBe(false);
  });

  it.each([
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'facebookexternalhit/1.1',
    'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)',
  ])('still waits for the crawlers of Next\'s own list: %s', (userAgent) => {
    expect(streams(userAgent)).toBe(false);
  });

  it.each([
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  ])('streams it to a browser: %s', (userAgent) => {
    expect(streams(userAgent)).toBe(true);
  });
});
