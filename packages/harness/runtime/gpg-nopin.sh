#!/bin/sh
# Wrapper used by Baton (R25.16) so OpenPGP signing never opens an interactive pinentry prompt.
# Preserves the user's configured gpg binary via BATON_ORIG_GPG (default: gpg).
exec "${BATON_ORIG_GPG:-gpg}" --batch --no-tty --pinentry-mode error "$@"
