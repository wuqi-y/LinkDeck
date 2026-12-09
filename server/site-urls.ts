import { SITE_URL_RUNTIME } from '../shared/site-resource.ts';

// The same small CSS/srcset tokenizer runs in the trusted viewer and relay.
export const siteUrls = new Function('return ' + SITE_URL_RUNTIME)() as {
  srcset(value: string, map: (value: string) => string): string;
  css(value: string, map: (value: string) => string): string;
};
