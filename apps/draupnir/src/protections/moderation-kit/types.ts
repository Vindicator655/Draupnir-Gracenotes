// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/** The typed shape of rules.json (the shared detection kit). */
export type Kit = {
  version: number;
  contact_placeholder: string;
  link_placeholder: string;
  digit_zero_codepoints: number[];
  zero_width_codepoints: number[][];
  separators: string[];
  max_separator_run: number;
  lookalike_digits: Record<string, string>;
  lookalike_min_real_digits: number;
  digit_words: Record<string, number>;
  digit_repeaters: Record<string, number>;
  spelled_separators: string[];
  spelled_min_tokens: number;
  spelled_min_words: number;
  india_prefixes: string[];
  india_first_digits: string;
  r2_min_digits: number;
  r2_max_digits: number;
  suspect_min_digits: number;
  suspect_max_digits: number;
  min_digits_without_plus: number;
  phone_guards: {
    meeting_words: string[];
    meeting_window: number;
    meeting_groupings: number[][];
    currency_markers: string[];
    currency_window: number;
  };
  triggers: string[];
  platform_words: string[];
  trigger_window: number;
  handle_min_length: number;
  handle_max_length: number;
  handle_chars: string;
  own_puppet_prefix: string;
  social_hosts: string[];
  social_path_hosts: Record<string, string[]>;
  shortener_hosts: string[];
  allow_hosts: string[];
  allow_path_hosts: Record<string, string[]>;
  tlds: string[];
  scheme_allow: string[];
  allowed_ports: number[];
  feed_max_age_hours: number;
  /** Published overrides only (never in rules.json): blocked hosts, site and subdomains, judged after the social and shortener blocks. */
  blocked_hosts?: string[];
};

export type Field =
  | "body"
  | "formatted_body"
  | "new_body"
  | "new_formatted_body"
  | "filename"
  | "new_filename";

export const FIELDS: readonly Field[] = [
  "body",
  "formatted_body",
  "new_body",
  "new_formatted_body",
  "filename",
  "new_filename",
];

export type FindingKind =
  | "phone"
  | "phone_suspect"
  | "handle"
  | "handle_suspect"
  | "social_link"
  | "shortener"
  | "feed"
  | "unknown_link"
  | "mismatch"
  | "scheme"
  | "host_form";

export type Finding = {
  kind: FindingKind;
  /** Code-point offsets. */
  start: number;
  end: number;
  field: Field;
};

export type Span = { start: number; end: number };

export type FeedLookup = {
  hasHost(host: string): boolean;
  hasUrl(url: string): boolean;
  ageHours(): number;
};

export type DetectSettings = {
  detectPhones: boolean;
  detectHandles: boolean;
  detectSocialLinks: boolean;
  detectEmails: boolean;
  spelledDigits: boolean;
  strictNumbers: boolean;
  allowHosts: string[];
  blockHosts: string[];
  blockShorteners: boolean;
  policy: "allowlist" | "blocklist_only";
  /** Overrides of the kit placeholders (the kit text is the default). */
  contactPlaceholder?: string;
  linkPlaceholder?: string;
  /** The kit to judge with: the built-in one unless a published ruleset was merged on top of it. */
  kit?: Kit;
};

export const DEFAULT_DETECT_SETTINGS: DetectSettings = {
  detectPhones: true,
  detectHandles: true,
  detectSocialLinks: true,
  detectEmails: false,
  spelledDigits: true,
  strictNumbers: false,
  allowHosts: [],
  blockHosts: [],
  blockShorteners: true,
  policy: "allowlist",
};
