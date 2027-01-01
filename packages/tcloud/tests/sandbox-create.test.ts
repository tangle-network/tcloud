import { afterEach, describe, expect, it, vi } from 'vitest'

const NOW = 1_700_000_000

function attestation(nonceHex: string) {
  return {
    tee_type: 'tdx',
    evidence: [9, 9, ...nonceReportData(nonceHex), 8, 8],
    measurement: [0xbe, 0xef],
    timestamp: NOW,
  }
}

function nitroAttestation(nonceHex: string) {
  return {
    ...attestation(nonceHex),
    tee_type: 'Nitro',
  }
}

function sevAttestation(nonceHex: string) {
  return {
    ...attestation(nonceHex),
    tee_type: 'Sev',
  }
}

function nonceReportData(nonceHex: string): number[] {
  const bytes = nonceHex.match(/../g)?.map(byte => Number.parseInt(byte, 16)) ?? []
  const reportData = new Array(64).fill(0)
  bytes.forEach((byte, index) => {
    reportData[index] = byte
  })
  return reportData
}

describe('TCloudSandbox.create', () => {
  afterEach(() => {
    vi.resetModules()
    vi.doUnmock('@tangle-network/sandbox')
    vi.unstubAllGlobals()
  })

  it('verifies TEE attestation by default and exposes status', async () => {
    const nonce = '11'.repeat(32)
    const createdSandbox = {
      id: 'sandbox-1',
      metadata: {
        teeAttestationJson: JSON.stringify(attestation(nonce)),
      },
    }
    const create = vi.fn(async () => createdSandbox)

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })
    const result = await client.create({
      tee: 'tdx',
      attestationNonce: nonce,
      attestationPolicy: {
        allowUnverifiedHardware: true,
        maxAgeSeconds: 60,
        now: NOW + 10,
      },
    })

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      confidential: expect.objectContaining({
        tee: 'tdx',
        attestationNonce: nonce,
        attestationRefresh: true,
      }),
    }))
    expect(result.verification?.valid).toBe(true)
    expect(result.attestationStatus).toEqual({
      requested: true,
      evidenceReturned: true,
      verified: true,
      nonceBound: true,
      errors: [],
    })
  })

  it('fails closed for TEE requests when hardware verification is not allowed', async () => {
    const nonce = '22'.repeat(32)
    const create = vi.fn(async () => ({
      id: 'sandbox-2',
      metadata: {
        teeAttestationJson: JSON.stringify(attestation(nonce)),
      },
    }))

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })

    await expect(client.create({
      tee: 'tdx',
      attestationNonce: nonce,
    })).rejects.toThrow('raw TDREPORT evidence is not remotely verifiable')
  })

  it('fails closed when returned attestation type does not match requested TEE', async () => {
    const nonce = '44'.repeat(32)
    const create = vi.fn(async () => ({
      id: 'sandbox-4',
      metadata: {
        teeAttestationJson: JSON.stringify(nitroAttestation(nonce)),
      },
    }))

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })

    await expect(client.create({
      tee: 'tdx',
      attestationNonce: nonce,
      attestationPolicy: {
        allowUnverifiedHardware: true,
      },
    })).rejects.toThrow('TEE type nitro is not accepted')
  })

  it('accepts provider requests only when attestation matches their hardware class', async () => {
    const nonce = '55'.repeat(32)
    const create = vi.fn(async () => ({
      id: 'sandbox-5',
      metadata: {
        teeAttestationJson: JSON.stringify(sevAttestation(nonce)),
      },
    }))

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })
    const result = await client.create({
      tee: 'azure',
      attestationNonce: nonce,
      attestationPolicy: {
        allowUnverifiedHardware: true,
      },
    })

    expect(result.verification?.valid).toBe(true)
    expect(result.verification?.attestation?.teeType).toBe('sev-snp')
  })

  it('rejects conflicting caller attestation policy before creation', async () => {
    const create = vi.fn(async () => ({ id: 'sandbox-6', metadata: {} }))

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })

    await expect(client.create({
      tee: 'tdx',
      attestationPolicy: {
        acceptedTeeTypes: ['nitro'],
        allowUnverifiedHardware: true,
      },
    })).rejects.toThrow('TEE attestation policy does not accept requested TEE type tdx')
    expect(create).not.toHaveBeenCalled()
  })

  it('fetches nonce-bound attestation when metadata does not include evidence', async () => {
    const nonce = '33'.repeat(32)
    const getTeeAttestation = vi.fn(async () => ({
      attestation: attestation(nonce),
    }))
    const createdSandbox = {
      id: 'sandbox-3',
      metadata: {},
      getTeeAttestation,
    }
    const create = vi.fn(async () => createdSandbox)

    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() {
        return { create }
      }),
    }))

    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'test-key' })
    const result = await client.create({
      tee: 'tdx',
      attestationNonce: nonce,
      attestationPolicy: {
        allowUnverifiedHardware: true,
      },
    })

    expect(getTeeAttestation).toHaveBeenCalledWith({ attestationNonce: nonce })
    expect(result.attestationStatus.verified).toBe(true)
    expect(result.attestationStatus.nonceBound).toBe(true)
  })

  // ── AgentProfile rendering ─────────────────────────────────────────
  // The declarative profile is carried as `backend.profile` on the
  // underlying SDK call. These tests prove every supported shape is
  // forwarded without translation:
  //   1. `agentProfile` alone → `backend = { profile }`
  //   2. `agentProfile` + `backend: "claude-code"` → both merge into
  //      `backend = { type, profile }`
  //   3. neither → `backend` undefined (SDK uses its default)

  it('forwards agentProfile alone as backend.profile', async () => {
    const create = vi.fn(async () => ({ id: 'sandbox-ap-1' }))
    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() { return { create } }),
    }))
    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'k' })
    const profile = {
      name: 'physim-coop',
      prompt: { systemPrompt: 'You are physim.' },
      mcp: { physim: { transport: 'http' as const, url: 'https://example/mcp/p1' } },
      subagents: { visual_design: { description: 'cad author', prompt: '…', maxSteps: 4 } },
    }
    await client.create({ agentProfile: profile })

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      backend: { profile },
    }))
  })

  it('merges agentProfile with backend type into backend.{type,profile}', async () => {
    const create = vi.fn(async () => ({ id: 'sandbox-ap-2' }))
    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() { return { create } }),
    }))
    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'k' })
    const profile = { name: 'physim-coop', tools: { search_kb: true } }
    await client.create({ backend: 'claude-code', agentProfile: profile })

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      backend: { type: 'claude-code', profile },
    }))
  })

  it('omits backend when neither type nor profile is set', async () => {
    const create = vi.fn(async () => ({ id: 'sandbox-ap-3' }))
    vi.doMock('@tangle-network/sandbox', () => ({
      Sandbox: vi.fn(function Sandbox() { return { create } }),
    }))
    const { TCloudSandbox } = await import('../src/sandbox')
    const client = new TCloudSandbox({ apiKey: 'k' })
    await client.create({ name: 'no-backend' })

    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({
      backend: expect.anything(),
    }))
  })
})
