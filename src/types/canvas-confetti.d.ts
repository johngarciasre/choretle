/**
 * `canvas-confetti` ships no type declarations. The ceremony page only needs
 * the default callable, so a minimal local shim keeps `strict` happy without
 * adding a dependency.
 */
declare module "canvas-confetti" {
  interface ConfettiOptions {
    particleCount?: number;
    spread?: number;
    origin?: { x?: number; y?: number };
    disableForReducedMotion?: boolean;
    [key: string]: unknown;
  }

  type ConfettiFn = (options?: ConfettiOptions) => Promise<null> | null;

  const confetti: ConfettiFn & {
    reset(): void;
  };

  export default confetti;
}
