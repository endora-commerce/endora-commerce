import { describe, expect, it } from 'vitest';
import { recordedWebhookUrl } from './recorded-url.js';

describe('recordedWebhookUrl (#2564)', () => {
  it.each([
    ['https://hooks.example.com/in?token=abc', 'https://hooks.example.com/in'],
    ['https://hooks.example.com:8443/a/b?x=1#part', 'https://hooks.example.com:8443/a/b'],
    ['https://hooks.example.com/in#part', 'https://hooks.example.com/in'],
    ['https://hooks.example.com/in?', 'https://hooks.example.com/in'],
    ['https://hooks.example.com?token=abc', 'https://hooks.example.com'],
    ['https://hooks.example.com/in#a?b', 'https://hooks.example.com/in'],
  ])('records %s as %s', (url, recorded) => {
    expect(recordedWebhookUrl(url)).toBe(recorded);
  });

  it.each(['https://hooks.example.com/in', 'http://Hooks.Example.com:80/In/', 'https://hooks.example.com'])(
    'records %s unchanged',
    (url) => {
      expect(recordedWebhookUrl(url)).toBe(url);
    },
  );
});
