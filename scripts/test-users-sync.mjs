import {
  MIN_BIOMETRIC_INGEST_KEY_LENGTH,
  validateConfig,
} from '../dist/src/config.js';
import { probeVps } from '../dist/src/probe.js';
import {
  extractDeviceUsers,
  fetchAllDeviceUsers,
  normalizeDeviceUser,
  shouldSyncDeviceUsers,
  syncDeviceUsers,
} from '../dist/src/sync.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// 1. JSON & XML extraction + normalization
const jsonPage = {
  UserInfoSearch: {
    responseStatusStrg: 'OK',
    totalMatches: 2,
    UserInfo: [
      { employeeNo: ' 1001 ', name: ' Ada Lovelace ', userType: 'normal', Valid: { enable: true } },
      { employeeNo: '1002', name: 'Grace', userType: '', Valid: { enable: false } },
      { employeeNo: '   ', name: 'Ignored' },
    ],
  },
};
const extractedJson = extractDeviceUsers(jsonPage).map(normalizeDeviceUser).filter(Boolean);
assert(extractedJson.length === 2, 'JSON UserInfo extraction did not produce 2 valid users.');
assert(extractedJson[0].employeeNo === '1001' && extractedJson[0].name === 'Ada Lovelace' && extractedJson[0].enabled === true, 'First JSON user normalized incorrectly.');
assert(extractedJson[1].employeeNo === '1002' && extractedJson[1].userType === 'normal' && extractedJson[1].enabled === false, 'Second JSON user normalized incorrectly.');

const xmlSingleUser = {
  UserInfoSearch: {
    responseStatusStrg: 'OK',
    totalMatches: '1',
    UserInfoList: {
      UserInfo: {
        employeeNo: '42',
        name: 'Alan Turing',
        userType: 'visitor',
        Valid: { enable: 'false' },
      },
    },
  },
};
const extractedXml = extractDeviceUsers(xmlSingleUser).map(normalizeDeviceUser).filter(Boolean);
assert(extractedXml.length === 1, 'XML single UserInfo extraction failed.');
assert(extractedXml[0].employeeNo === '42' && extractedXml[0].userType === 'visitor' && extractedXml[0].enabled === false, 'XML user Valid.enable string was not parsed as false.');

// 2. Scheduling policy
const now = new Date('2026-12-15T01:00:00.000Z');
assert(shouldSyncDeviceUsers('manual', now.toISOString(), now) === true, 'Manual sync must always sync device users.');
assert(shouldSyncDeviceUsers('morning_catch_up', now.toISOString(), now) === true, 'Morning catch-up must always sync device users.');
assert(shouldSyncDeviceUsers('biometric_trigger', null, now) === false, 'Real-time tap triggers must skip user directory sync.');
assert(shouldSyncDeviceUsers('watchdog', null, now) === false, 'Watchdog ticks must skip user directory sync.');
assert(shouldSyncDeviceUsers('scheduled', null, now) === true, 'Scheduled sync should run when never synced.');
assert(
  shouldSyncDeviceUsers('scheduled', new Date(now.getTime() - 5 * 60_000).toISOString(), now) === false,
  'Scheduled sync should throttle within 15 minutes.',
);
assert(
  shouldSyncDeviceUsers('scheduled', new Date(now.getTime() - 16 * 60_000).toISOString(), now) === true,
  'Scheduled sync should run once throttle window elapses.',
);

// 3. Pagination & partial-read protection
let pageCall = 0;
const completeFetch = await fetchAllDeviceUsers({
  beginUserSearch: () => true,
  searchUsers: async ({ position }) => {
    pageCall += 1;
    if (position === 0) {
      return {
        UserInfoSearch: {
          responseStatusStrg: 'MORE',
          totalMatches: 2,
          UserInfo: [{ employeeNo: '1', name: 'One', Valid: { enable: true } }],
        },
      };
    }
    return {
      UserInfoSearch: {
        responseStatusStrg: 'OK',
        totalMatches: 2,
        UserInfo: [{ employeeNo: '2', name: 'Two', Valid: { enable: true } }],
      },
    };
  },
});
assert(completeFetch.complete === true && completeFetch.users.length === 2 && pageCall === 2, 'Paginated user fetch did not complete cleanly.');

let pushedOnPartial = false;
const partialState = { lastUserSyncAt: null };
const didSyncPartial = await syncDeviceUsers(partialState, 'manual', now, {
  fetchUsers: async () => ({ users: [{ employeeNo: '1', name: 'One', userType: 'normal', enabled: true }], complete: false }),
  pushUsers: async () => {
    pushedOnPartial = true;
    return { total: 1, created: 1, updated: 0, removed: 0, syncedAt: now.toISOString() };
  },
});
assert(didSyncPartial === false && pushedOnPartial === false && partialState.lastUserSyncAt === null, 'Partial device read must never push to VPS.');

let pushedUsers = null;
const fullState = { lastUserSyncAt: null };
const didSyncFull = await syncDeviceUsers(fullState, 'manual', now, {
  fetchUsers: async () => ({ users: completeFetch.users, complete: true }),
  pushUsers: async (users) => {
    pushedUsers = users;
    return { total: users.length, created: 2, updated: 0, removed: 0, syncedAt: now.toISOString() };
  },
});
assert(didSyncFull === true && pushedUsers?.length === 2 && fullState.lastUserSyncAt === now.toISOString(), 'Full device user sync did not push and update state.');

// 4. Config validation requires BIOMETRIC_INGEST_KEY >= 32 chars
const validKey = 'a'.repeat(MIN_BIOMETRIC_INGEST_KEY_LENGTH);
const baseConfig = {
  HIKVISION_HOST: '10.10.0.52',
  HIKVISION_USER: 'admin',
  HIKVISION_PASS: 'secret',
  VPS_URL: 'https://erp-api.geoplanph.com/api/v1',
  BIOMETRIC_INGEST_KEY: validKey,
  SYNC_INTERVAL_MINUTES: 30,
  SYNC_START_TIME: '09:00',
  SYNC_END_TIME: '20:00',
  REALTIME_ENABLED: true,
};
assert(validateConfig(baseConfig).BIOMETRIC_INGEST_KEY === validKey, 'Valid BIOMETRIC_INGEST_KEY was rejected.');

let threwShortKey = false;
try {
  validateConfig({ ...baseConfig, BIOMETRIC_INGEST_KEY: 'too-short' });
} catch {
  threwShortKey = true;
}
assert(threwShortKey, 'Short BIOMETRIC_INGEST_KEY should fail validation.');

// 5. probeVps checks x-biometric-key against /attendance/biometrics/ids
const originalFetch = globalThis.fetch;
try {
  const missingKey = await probeVps('https://api.example.com/api/v1', '');
  assert(!missingKey.ok && missingKey.message.includes('ingest key'), 'probeVps should require ingest key.');

  let seenUrl = '';
  let seenKey = '';
  globalThis.fetch = async (url, init) => {
    seenUrl = String(url);
    seenKey = new Headers(init?.headers).get('x-biometric-key') ?? '';
    return new Response(JSON.stringify({ data: { biometricsIds: [] } }), { status: 200 });
  };
  const okProbe = await probeVps('https://api.example.com/api/v1/', validKey);
  assert(okProbe.ok && seenUrl === 'https://api.example.com/api/v1/attendance/biometrics/ids' && seenKey === validKey, 'probeVps did not send x-biometric-key to /attendance/biometrics/ids.');

  globalThis.fetch = async () => new Response(null, { status: 401 });
  const rejectedProbe = await probeVps('https://api.example.com/api/v1', validKey);
  assert(!rejectedProbe.ok && rejectedProbe.message.includes('rejected'), 'probeVps should report 401 key rejection clearly.');

  globalThis.fetch = async () => new Response(null, { status: 404 });
  const notFoundProbe = await probeVps('https://api.example.com', validKey);
  assert(!notFoundProbe.ok && notFoundProbe.message.includes('404'), 'probeVps should report 404 endpoint mismatch clearly.');
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Device users sync, config validation, and VPS probe tests passed.');
