import { describe, expect, it } from 'vitest';
import { authorityOfHost, parseOrigin } from './server.ts';

// #576 / #577: Host and Origin authority normalization at the request-origin guard.
describe('authorityOfHost', () => {
  it('keeps hostname:port for ordinary hosts', () => {
    expect(authorityOfHost('127.0.0.1:4321')).toBe('127.0.0.1:4321');
    expect(authorityOfHost('LocalHost.:4321')).toBe('localhost:4321');
    expect(authorityOfHost('localhost')).toBe('localhost');
  });

  it('adds no empty-port colon to an unbracketed expanded IPv6 Host', () => {
    expect(authorityOfHost('0:0:0:0:0:0:0:1')).toBe('[0:0:0:0:0:0:0:1]');
    expect(authorityOfHost('::1')).toBe('[0:0:0:0:0:0:0:1]');
  });

  it('keeps the port of a bracketed IPv6 Host', () => {
    expect(authorityOfHost('[::1]:4321')).toBe('[0:0:0:0:0:0:0:1]:4321');
    expect(authorityOfHost('[::1]')).toBe('[0:0:0:0:0:0:0:1]');
  });

  it('matches the Origin authority for the same IPv6 loopback', () => {
    expect(authorityOfHost('0:0:0:0:0:0:0:1')).toBe(parseOrigin('http://[::1]')!.authority);
    expect(authorityOfHost('[::1]:4321')).toBe(parseOrigin('http://[::1]:4321')!.authority);
  });

  it.each([
    undefined,
    '',
    '[::1]@evil.com',
    '127.0.0.1:evil.com',
    '0:0:0:0:0:0:0:1:80',
    '1:2:3',
    '::1::2',
    '[::1',
    'a:b:c:d:e:f:g:h',
  ])('rejects the malformed authority %j', (host) => {
    expect(authorityOfHost(host)).toBe('');
  });
});

describe('parseOrigin', () => {
  it('derives hostname and authority from one parse', () => {
    expect(parseOrigin('http://localhost:5173')).toEqual({ hostname: 'localhost', authority: 'localhost:5173' });
    expect(parseOrigin('https://127.0.0.1')).toEqual({ hostname: '127.0.0.1', authority: '127.0.0.1' });
  });

  it('keeps the hostname but no authority for a non-http(s) scheme', () => {
    expect(parseOrigin('ftp://127.0.0.1')).toEqual({ hostname: '127.0.0.1', authority: null });
  });

  it('returns null for an unparseable Origin', () => {
    expect(parseOrigin('null')).toBeNull();
    expect(parseOrigin('')).toBeNull();
  });
});
