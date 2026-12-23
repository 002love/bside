import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkForUpdate,
  fetchUpdateStatus,
  installPercent,
  installUpdate,
  saveUpdateSettings,
} from './updatesApi';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => Response.json({ current: '0.18.0' }));
  vi.stubGlobal('fetch', fetchMock);
});

describe('updatesApi', () => {
  it('uses the method and address the server expects', async () => {
    await fetchUpdateStatus();
    await saveUpdateSettings({ dismissed_version: '0.19.0' });
    await checkForUpdate();
    const status = await installUpdate();

    expect(status.current).toBe('0.18.0');
    expect(
      fetchMock.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url, init?.body]),
    ).toEqual([
      ['GET', '/api/update', undefined],
      ['PATCH', '/api/update/settings', '{"dismissed_version":"0.19.0"}'],
      ['POST', '/api/update/check', undefined],
      ['POST', '/api/update/install', undefined],
    ]);
  });

  it('passes on why the server refused', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ error: 'Could not reach GitHub', code: 'check_failed' }, { status: 502 }),
    );
    await expect(checkForUpdate()).rejects.toMatchObject({
      message: 'Could not reach GitHub',
      code: 'check_failed',
      status: 502,
    });
  });
});

describe('installPercent', () => {
  it('shows whole percents, and nothing while the size is unknown', () => {
    expect(installPercent({ phase: 'downloading', progress: 0.29 })).toBe('29%');
    expect(installPercent({ phase: 'downloading', progress: 0 })).toBe('0%');
    expect(installPercent({ phase: 'downloading', progress: null })).toBeNull();
    expect(installPercent({ phase: 'installing' })).toBeNull();
  });
});
