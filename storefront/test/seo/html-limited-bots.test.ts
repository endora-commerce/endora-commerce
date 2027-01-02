import { describe, expect, it } from 'vitest';
import streaming from 'next/dist/server/lib/streaming-metadata.js';
import htmlBots from 'next/dist/shared/lib/router/utils/html-bots.js';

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

  // The crawlers that fetch a page to answer or search with it: an answer engine reads the HTML it
  // receives and runs no script, so a canonical or `hreflang` streamed into the body is lost on it.
  it.each([
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'CCBot/2.0 (https://commoncrawl.org/faq/)',
    'Mozilla/5.0 (compatible; SeznamBot/4.0; +https://o-seznam.cz/napoveda/vyhledavani/en/seznambot-crawler/)',
  ])('waits for an answer-engine or search crawler: %s', (userAgent) => {
    expect(streams(userAgent)).toBe(false);
  });

  it.each([
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
  ])('streams it to a browser: %s', (userAgent) => {
    expect(streams(userAgent)).toBe(true);
  });

  it('is matched anywhere in the user agent, as Next\'s own list is: no anchor is added', () => {
    expect(config.htmlLimitedBots.source.startsWith(htmlBots.HTML_LIMITED_BOT_UA_RE.source)).toBe(true);
    expect(config.htmlLimitedBots.source).not.toMatch(/^\^|\$$/);
    expect(config.htmlLimitedBots.flags).toBe('i');
  });
});
