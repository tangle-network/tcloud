/**
 * Private Router — operator rotation strategies for privacy-preserving inference.
 *
 * Each strategy determines how requests are distributed across operators
 * to minimize the information any single operator can gather about a user's
 * conversation patterns.
 */

export interface OperatorInfo {
  slug: string
  endpointUrl: string
  region: string
  reputationScore: number
  avgLatencyMs: number
  models: string[]
}

export type RoutingStrategy =
  | 'round-robin'      // Cycle through operators sequentially
  | 'random'           // Random operator each request
  | 'geo-distributed'  // Spread across regions
  | 'min-exposure'     // Switch after N requests per operator
  | 'latency-aware'    // Rotate but prefer low-latency operators

export interface PrivateRouterConfig {
  strategy: RoutingStrategy
  /** Max requests to same operator before forced rotation */
  maxRequestsPerOperator: number
  /** Minimum number of distinct operators to use */
  minOperators: number
  /** Region preferences (operators in these regions preferred) */
  preferRegions?: string[]
  /** Exclude specific operators */
  excludeOperators?: string[]
  /** Enable context summarization between operator switches (reduces info leakage) */
  summarizeOnSwitch: boolean
}

interface OperatorUsage {
  slug: string
  requestCount: number
  lastUsedAt: number
}

function secureRandom(): number {
  const arr = new Uint32Array(1)
  crypto.getRandomValues(arr)
  return arr[0] / (0xffffffff + 1)
}

export class PrivateRouter {
  private config: PrivateRouterConfig
  private operators: OperatorInfo[] = []
  private usage: Map<string, OperatorUsage> = new Map()
  private currentIndex = 0
  private totalRequests = 0
  /** Slug of the most-recently-selected operator. Populated on each selectOperator() hit. */
  private _lastSelectedSlug: string | null = null

  constructor(config: Partial<PrivateRouterConfig> = {}) {
    this.config = {
      strategy: config.strategy || 'round-robin',
      maxRequestsPerOperator: config.maxRequestsPerOperator || 5,
      minOperators: config.minOperators || 3,
      preferRegions: config.preferRegions,
      excludeOperators: config.excludeOperators,
      summarizeOnSwitch: config.summarizeOnSwitch ?? false,
    }
  }

  /** Set the available operator pool */
  setOperators(operators: OperatorInfo[]) {
    let filtered = operators.filter(
      (o) => !this.config.excludeOperators?.includes(o.slug)
    )
    if (this.config.preferRegions?.length) {
      // Sort preferred regions first, but keep others as fallback
      filtered.sort((a, b) => {
        const aPreferred = this.config.preferRegions!.includes(a.region) ? 0 : 1
        const bPreferred = this.config.preferRegions!.includes(b.region) ? 0 : 1
        return aPreferred - bPreferred
      })
    }
    this.operators = filtered
  }

  /** Select the next operator for a request */
  selectOperator(model: string): OperatorInfo | null {
    const eligible = this.operators.filter((o) => o.models.includes(model))
    if (eligible.length === 0) return null

    if (eligible.length < this.config.minOperators) {
      console.warn(
        `[PrivateRouter] Only ${eligible.length} eligible operator(s) for model "${model}", ` +
        `but minOperators requires ${this.config.minOperators}. Refusing to route.`
      )
      return null
    }

    const op = this.choose(eligible)
    this.totalRequests++
    this.currentIndex++
    this.recordUsage(op)
    return op
  }

  /** Should we summarize context before this request? (operator is changing) */
  shouldSummarize(model: string): boolean {
    if (!this.config.summarizeOnSwitch) return false
    const next = this.peekNextOperator(model)
    const last = this.getLastUsedOperator()
    return next !== null && last !== null && next.slug !== last.slug
  }

  /** Get privacy stats */
  getStats() {
    return {
      totalRequests: this.totalRequests,
      operatorsUsed: this.usage.size,
      operatorBreakdown: Array.from(this.usage.values()).map((u) => ({
        slug: u.slug,
        requests: u.requestCount,
        lastUsed: u.lastUsedAt,
      })),
      strategy: this.config.strategy,
    }
  }

  // ─── Strategies ────────────────────────────────────────────
  // They only choose. selectOperator() records the use, so a look ahead changes nothing.

  private choose(eligible: OperatorInfo[]): OperatorInfo {
    switch (this.config.strategy) {
      case 'random': return eligible[Math.floor(secureRandom() * eligible.length)]
      case 'geo-distributed': {
        const regional = this.leastUsedRegion(eligible)
        return regional[Math.floor(secureRandom() * regional.length)]
      }
      case 'min-exposure': return this.leastExposed(eligible)
      case 'latency-aware': return this.latencyAware(eligible)
      default: return eligible[this.currentIndex % eligible.length]
    }
  }

  private requestsTo(op: OperatorInfo): number {
    return this.usage.get(op.slug)?.requestCount || 0
  }

  private leastUsedRegion(eligible: OperatorInfo[]): OperatorInfo[] {
    const regionUsage = new Map<string, number>()
    for (const op of eligible) {
      regionUsage.set(op.region, (regionUsage.get(op.region) || 0) + this.requestsTo(op))
    }
    const [[target]] = [...regionUsage].sort((a, b) => a[1] - b[1])
    return eligible.filter((o) => o.region === target)
  }

  /** The least-used operator other than the last one. The last one only when there is no other. */
  private leastExposed(eligible: OperatorInfo[]): OperatorInfo {
    const last = this.getLastUsedOperator()
    const others = eligible.filter((o) => o.slug !== last?.slug)
    return (others.length > 0 ? others : [...eligible]).sort((a, b) => this.requestsTo(a) - this.requestsTo(b))[0]
  }

  private latencyAware(eligible: OperatorInfo[]): OperatorInfo {
    // Weighted random: lower latency = higher probability, but still rotate
    const weights = eligible.map((o) => Math.max(1 / Math.max(o.avgLatencyMs, 10) - this.requestsTo(o) * 0.1, 0.01))
    let r = secureRandom() * weights.reduce((s, w) => s + w, 0)
    return eligible.find((_, i) => (r -= weights[i]) <= 0) ?? eligible[eligible.length - 1]
  }

  // ─── Helpers ───────────────────────────────────────────────

  private recordUsage(op: OperatorInfo) {
    const existing = this.usage.get(op.slug)
    this.usage.set(op.slug, {
      slug: op.slug,
      requestCount: (existing?.requestCount || 0) + 1,
      lastUsedAt: Date.now(),
    })
    this._lastSelectedSlug = op.slug
  }

  /** Slug of the most-recently-selected operator (null before the first call). */
  get lastSelectedSlug(): string | null {
    return this._lastSelectedSlug
  }

  private getLastUsedOperator(): OperatorInfo | null {
    return this.operators.find((o) => o.slug === this._lastSelectedSlug) || null
  }

  /** The operator the next request may go to. The random strategies name another one than the last whenever they could pick it. */
  private peekNextOperator(model: string): OperatorInfo | null {
    const eligible = this.operators.filter((o) => o.models.includes(model))
    if (eligible.length === 0 || eligible.length < this.config.minOperators) return null
    switch (this.config.strategy) {
      case 'geo-distributed': return this.leastUsedRegion(eligible)[0]
      case 'random':
      case 'latency-aware': {
        const last = this.getLastUsedOperator()
        return eligible.find((o) => o.slug !== last?.slug) ?? eligible[0]
      }
      default: return this.choose(eligible)
    }
  }
}
