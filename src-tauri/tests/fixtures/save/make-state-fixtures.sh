#!/usr/bin/env bash
# Build the file-STATE fixtures for Save / Save As tests (these can't live in git).
# Usage: make-state-fixtures.sh <empty-or-new-dir>     Needs: setfacl, setfattr (apt: acl attr)
set -euo pipefail
dir=${1:?usage: make-state-fixtures.sh DIR}
[ -d "$dir" ] && chmod -R u+w "$dir" 2>/dev/null && rm -rf "$dir"
mkdir -p "$dir" && cd "$dir"
printf '# Plain file\n\nOriginal text.\n'           > plain.md                          # S1
printf '# Read-only\n'                               > read-only.md;  chmod 0444 read-only.md      # S2
mkdir ro-folder; printf '# In a read-only folder\n'  > ro-folder/note.md; chmod 0555 ro-folder     # S3
printf '# ACL\n'                                     > acl.md; chmod 0644 acl.md
setfacl -m u:nobody:--- acl.md                                                         # S4
printf '# xattr\n'                                   > xattr.md; setfattr -n user.anothermd-test -v keep xattr.md   # S5
printf '# Hard link\n'                               > hardlink-a.md; ln hardlink-a.md hardlink-b.md            # S6
printf '# Symlink target\n'                          > target.md; ln -s target.md symlink.md                    # S7
printf '# Chain target\n'                            > chain-target.md; ln -s chain-target.md link2.md; ln -s link2.md link1.md  # S8
ln -s missing.md dangling.md                                                           # S9
echo "built in $(pwd):"; ls -la
echo "--- acl.md ACL:"; getfacl -p acl.md 2>/dev/null | grep -v '^#'
echo "--- xattr.md attrs:"; getfattr -d xattr.md 2>/dev/null | grep -v '^#'
echo "--- hard links: $(stat -c '%h links, inode %i' hardlink-a.md)"
