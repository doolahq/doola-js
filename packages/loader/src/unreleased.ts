import type { DoolaOptions } from '@doola/js';
import type { AppMessage } from '@doola/sdk-protocol';

/**
 * Options the loader already reads that `@doola/js` does not declare yet.
 *
 * The loader reaches every partner's page on its next load, while the public
 * types are public the day they merge. An option whose product side is not
 * live yet is therefore declared here, outside the public contract. Its
 * release moves it into `DoolaOptions`, with its full documentation, and
 * removes it from this file.
 */
export interface UnreleasedOptions {
  /**
   * The payment handoff for a company the founder already has and adds inside
   * the SDK (PENG-8751). Typed by the `imported` message, so it gets the
   * company id and nothing else. Moves to `DoolaOptions` at the PENG-8753
   * release.
   */
  onImported?: ((event: Extract<AppMessage, { type: 'imported' }>['payload']) => void) | undefined;
}

/** What `init` accepts: the public contract, plus what is not released yet. */
export type LoaderOptions = DoolaOptions & UnreleasedOptions;
