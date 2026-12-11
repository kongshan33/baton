/** Only stable reason codes cross the boundary from the isolated probe to the fleet. */
export class CertificationError extends Error {
  constructor(
    readonly reason: string,
    readonly outcome: 'blocked' | 'failed' = 'blocked',
  ) {
    super(reason);
  }
}
