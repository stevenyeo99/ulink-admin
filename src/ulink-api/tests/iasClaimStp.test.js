const { findReadyReport, buildFromDatetime, csrDestination } = require('../modules/ias-claim-stp/service');

// Pure-logic regression for ias-claim-stp's report-matching and formatting — no DB/network,
// same spirit as tests/consoleUpload.test.js. The real IAS call (getClaimStatus/downloadFile)
// is exercised via the dev preview endpoint and a real job run instead.

describe('findReadyReport', () => {
  // Shape taken directly from the real sample
  // docs/imp/day1/IAS/ias_get_claim_status_response.json — three status-history rows for
  // one claim, only the middle one carries the settlement report.
  const results = [
    { SCMA_OID_CL_STATUS: 'CL_STATUS_PV', FILENAME: '', PATH: '' },
    { SCMA_OID_CL_STATUS: 'CL_STATUS_FC', FILENAME: 'CSR_CC_02_2511230003.pdf', PATH: '/AYAS/Claims/2026/01-16/000716-000/' },
    { SCMA_OID_CL_STATUS: 'CL_STATUS_FC', FILENAME: '', PATH: '' },
  ];

  it('finds the row with CL_STATUS_FC and a non-empty filename/path', () => {
    const report = findReadyReport(results);
    expect(report).toEqual({
      SCMA_OID_CL_STATUS: 'CL_STATUS_FC',
      FILENAME: 'CSR_CC_02_2511230003.pdf',
      PATH: '/AYAS/Claims/2026/01-16/000716-000/',
    });
  });

  it('returns null when no row has both CL_STATUS_FC and a filename', () => {
    const notReady = [{ SCMA_OID_CL_STATUS: 'CL_STATUS_PV', FILENAME: '', PATH: '' }];
    expect(findReadyReport(notReady)).toBeNull();
  });

  it('does not match a non-empty filename on a row that is not CL_STATUS_FC', () => {
    const wrongStatus = [{ SCMA_OID_CL_STATUS: 'CL_STATUS_PV', FILENAME: 'should-not-match.pdf', PATH: '/some/path/' }];
    expect(findReadyReport(wrongStatus)).toBeNull();
  });

  it('returns null for a non-array input', () => {
    expect(findReadyReport(undefined)).toBeNull();
  });

  // Real IAS answer for claim 2605110018 (2026-12-22): JD3 rejected it, set it back to pending, and later paid it in full.
  describe('a claim set back to pending after the first approval', () => {
    const row = (status, time, file = '', pay = '') => ({ SCMA_OID_CL_STATUS: `CL_STATUS_${status}`, CRT_DATETIME: `12222026_${time}`, FILENAME: file, PATH: file && '/AYAS/', PAY_AMT: pay });
    const history = [
      row('NC', '15:32'), row('RA', '15:39'),
      row('FC', '15:41', '', 0), row('FC', '15:41', 'CSR_CC_02.pdf', 0), row('PV', '15:41'),
      row('FC', '15:43', '', 0), row('PV', '15:50'),
      row('FC', '15:50', '', 66000), row('FC', '15:50', 'CSR_CC_03.pdf', 66000),
    ];
    const pickedAfter = (count) => findReadyReport(history.slice(0, count))?.FILENAME ?? null;

    it('uses the report only while the claim stands approved', () => {
      expect(pickedAfter(4)).toBe('CSR_CC_02.pdf');
      expect(pickedAfter(5)).toBeNull(); // pending again
      expect(pickedAfter(6)).toBeNull(); // approved again, its report not made yet
      expect(pickedAfter(7)).toBeNull(); // pending again
      expect(pickedAfter(8)).toBeNull();
      expect(findReadyReport(history)).toMatchObject({ FILENAME: 'CSR_CC_03.pdf', PAY_AMT: 66000 });
    });

    it('keeps the order of IAS when a time is missing, so a reset still counts', () => {
      expect(findReadyReport([...history, { ...row('PV', ''), CRT_DATETIME: '' }])).toBeNull();
    });

    it('takes only a CSR file, not another document of the claim', () => {
      expect(findReadyReport([...history, row('FC', '15:51', 'LETTER_01.pdf')])?.FILENAME).toBe('CSR_CC_03.pdf');
    });

    it('goes by the time of the rows, not the order IAS lists them in, across a new year too', () => {
      const late = history.slice(5);
      expect(findReadyReport([...late, ...history.slice(0, 5)])?.FILENAME).toBe('CSR_CC_03.pdf');
      const newYear = { ...row('PV', '09:00'), CRT_DATETIME: '01022027_09:00' };
      expect(findReadyReport([newYear, ...history])).toBeNull();
    });
  });
});

describe('buildFromDatetime', () => {
  it('formats as MMDDYYYY_00:00', () => {
    expect(buildFromDatetime(new Date('2026-09-15T03:00:00Z'))).toBe('09152026_00:00');
  });
});

describe('csrDestination', () => {
  it('builds yyyy/MM/dd/{claimNo}/CSR/{filename}', () => {
    const now = new Date('2026-01-16T00:00:00Z');
    const dest = csrDestination({ now, claimNo: '2511230003', filename: 'CSR_CC_02_2511230003.pdf' });
    expect(dest).toBe('2026/01/16/2511230003/CSR/CSR_CC_02_2511230003.pdf');
  });
});
