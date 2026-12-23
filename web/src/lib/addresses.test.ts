import { describe, expect, it } from 'vitest';
import { bareAddress, isOwnAddress, reachOf } from './addresses';

describe('reachOf', () => {
  it.each([
    ['https://bside.example.com', 'internet'],
    ['http://203.0.113.9:8787', 'internet'],
    ['http://172.32.0.1', 'internet'],
    ['http://[2001:db8::1]:8787', 'internet'],
    ['http://192.168.1.5:8787', 'network'],
    ['http://172.17.0.2:8787', 'network'],
    ['http://10.0.0.2', 'network'],
    ['http://homeserver:8787', 'network'],
    ['http://homeserver.local:8787', 'network'],
    ['http://fritz.box', 'network'],
    ['http://[fd12:3456::1]', 'network'],
    ['https://server.tail1234.ts.net', 'tailnet'],
    ['http://100.101.102.103:8787', 'tailnet'],
    ['http://[fd7a:115c:a1e0::1]', 'tailnet'],
    ['http://localhost:5173', 'computer'],
    ['http://127.0.0.1:8787', 'computer'],
    ['http://[::1]:8787', 'computer'],
  ])('%s: %s', (address, reach) => {
    expect(reachOf(address)).toBe(reach);
  });
});

describe('isOwnAddress', () => {
  it('takes what the server takes', () => {
    for (const address of ['https://bside.example.com', 'http://192.168.1.5:8787/']) {
      expect(isOwnAddress(address), address).toBe(true);
    }
    for (const address of [
      'bside.example.com',
      'ftp://bside.example.com',
      'https://me:secret@bside.example.com',
      'https://bside.example.com/?a=b',
    ]) {
      expect(isOwnAddress(address), address).toBe(false);
    }
  });
});

it('shows addresses without what nobody reads', () => {
  expect(bareAddress('https://bside.example.com/')).toBe('bside.example.com');
  expect(bareAddress('http://192.168.1.5:8787')).toBe('192.168.1.5:8787');
});
