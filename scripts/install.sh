#!/bin/sh
# Also safe when sourced, or when an upstream bootstrap pipes the script to sh.
printf '%s\n' 'Online installation is disabled for this distribution. Use a verified local archive.' >&2
return 1 2>/dev/null || exit 1
