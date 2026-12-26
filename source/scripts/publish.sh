#!/bin/sh
# Publishes the built app to GitHub Pages under ashrafmash/pengfarm.
# The token is read from the vault file by the askpass helper; it never appears
# in a command line, a log, or this script.
set -e

APP=/workspace/pengfarm-mobile
PUB=/workspace/publish
VAULT=/home/sandbox/.vault/github-ashrafmash-7425d1/password
REPO=ashrafmash/pengfarm

cd "$APP"
node scripts/build.mjs --base=/pengfarm/

rm -rf "$PUB"
mkdir -p "$PUB"
cp -r dist/. "$PUB"/
cp LICENSE README.md "$PUB"/
mkdir -p "$PUB/source"
cp -r src migrations scripts tests package.json tsconfig.json "$PUB/source"/
rm -f "$PUB/source/tests/debug1.mjs"
find "$PUB" -type d -exec chmod 755 {} +
find "$PUB" -type f -exec chmod 644 {} +

cd "$PUB"
git init -q -b main
git config user.email "premieremash2@gmail.com"
git config user.name "Ashraf Shola"
git add -A
git commit -q -m "Pengfarm 6.2 — phone build: offline PWA, data on the device

The same farm ERP as the desktop build, rebuilt to run entirely in the
phone's browser: SQLite (WebAssembly) in place of the server database,
the database file kept on the device, a service worker for offline use,
and install-to-home-screen metadata. MIT licence."

# askpass: git asks for a username and a password; only the password is secret.
cat > /tmp/askpass.sh <<'ASK'
#!/bin/sh
case "$1" in
  *sername*) echo "x-access-token" ;;
  *) cat "$VAULT_PATH" ;;
esac
ASK
chmod 700 /tmp/askpass.sh

# Create the repository if it is not there yet.
CODE=$(curl -s -o /tmp/repo.json -w '%{http_code}' -K - \
  -X POST https://api.github.com/user/repos \
  -d "{\"name\":\"pengfarm\",\"description\":\"Cattle fattening farm ERP — phone build (offline, data on the device). MIT.\",\"private\":false,\"has_issues\":true,\"has_wiki\":false}" <<CFG
header = "Authorization: token $(cat $VAULT)"
header = "User-Agent: pengfarm-build"
header = "Accept: application/vnd.github+json"
CFG
)
echo "create repo -> HTTP $CODE"
grep -o '"full_name": *"[^"]*"' /tmp/repo.json | head -1 || true

export VAULT_PATH="$VAULT"
export GIT_ASKPASS=/tmp/askpass.sh
export GIT_TERMINAL_PROMPT=0
git remote remove origin 2>/dev/null || true
git remote add origin "https://github.com/$REPO.git"
git push -q -f -u origin main
echo "pushed"
rm -f /tmp/askpass.sh
