#!/bin/sh
# Builds the signed APK in Docker. Your server's addresses and its certificate go into the APK, never into git.
#   android/build.sh [path to Homebot's .env] [output folder]
# By default the app lands in dist/ beside that .env, where Homebot offers it to signed-in people.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
env_file=${1:-$here/../.env}
out=${2:-$(dirname "$env_file")/dist}
# this key signs every update: lose it and the app must be uninstalled before a new one installs
keys=${HOMEBOT_KEYS:-$HOME/.config/homebot/android}
sites=$here/app/src/main/assets/sites.txt
ports=$here/app/src/main/assets/app-ports.txt
cert=$here/app/src/main/res/raw/homebot_ca.crt
mkdir -p "$out" "$keys" "$(dirname "$cert")"
chmod 700 "$keys"
[ -f "$keys/password" ] || (umask 077; openssl rand -hex 16 > "$keys/password")
grep '^HOMEBOT_SITES=' "$env_file" | cut -d= -f2- | tr -d '"' | tr ',' '\n' | sed 's/^ *//;s/ *$//;s:/$::' | grep '^https://' > "$sites"
# the apps' ports, as agents/app-box.js reads them
range=$(grep '^HOMEBOT_APP_PORTS=' "$env_file" | tail -1 | cut -d= -f2- | tr -d '" ') || true
range=${range:-18500-18539}
echo "$range" | grep -Eqx '[0-9]+-[0-9]+' || { echo "HOMEBOT_APP_PORTS must be a range like 18500-18539, not $range" >&2; exit 1; }
echo "$range" > "$ports"
docker exec ignis-caddy cat /data/caddy/pki/authorities/local/root.crt > "$cert" # the public certificate, not its key
# Homebot's own Tailscale connection (tailnet/) as an Android library; Go and the NDK are cached in Docker volumes
mkdir -p "$here/app/libs"
docker run --rm -v "$here/tailnet":/src:ro -v "$here/app/libs":/out \
  -v homebot-go:/opt/go -v homebot-gomod:/root/go/pkg/mod -v homebot-gocache:/root/.cache -v homebot-ndk:/opt/android-sdk-linux/ndk \
  ghcr.io/cirruslabs/android-sdk:35 sh -ec "
    [ -x /opt/go/bin/go ] || curl -fsSL https://go.dev/dl/go1.25.5.linux-amd64.tar.gz | tar -xz -C /opt/go --strip-components=1
    export PATH=/opt/go/bin:/root/go/bin:\$PATH GOTOOLCHAIN=auto
    [ -d \$ANDROID_HOME/ndk/27.2.12479018 ] || yes | sdkmanager 'ndk;27.2.12479018' >/dev/null
    cp -r /src /build && cd /build
    go install golang.org/x/mobile/cmd/gomobile@v0.0.0-20261210021432-8278c22f72ca golang.org/x/mobile/cmd/gobind@v0.0.0-20261210021432-8278c22f72ca
    ANDROID_NDK_HOME=\$ANDROID_HOME/ndk/27.2.12479018 gomobile bind -target=android/arm64 -androidapi 29 -ldflags='-s -w' -o /out/tailnet.aar .
    rm -f /out/tailnet-sources.jar; chown $(id -u):$(id -g) /out/tailnet.aar"
version=$(sed -n "s/.*versionName '\(.*\)'.*/\1/p" "$here/app/build.gradle")
KEY_PASSWORD=$(cat "$keys/password") docker run --rm -e KEY_PASSWORD \
  -v "$here":/src:ro -v "$out":/out -v "$keys":/keys -v homebot-gradle:/root/.gradle \
  ghcr.io/cirruslabs/android-sdk:35 sh -ec "
    [ -f /keys/homebot.jks ] || keytool -genkeypair -keystore /keys/homebot.jks -alias homebot -keyalg RSA -keysize 4096 \
      -validity 36500 -storepass \"\$KEY_PASSWORD\" -keypass \"\$KEY_PASSWORD\" -dname CN=Homebot
    cp -r /src /build && cd /build && rm -rf out app/build .gradle
    ./gradlew --no-daemon -q testReleaseUnitTest lintRelease assembleRelease
    cp app/build/outputs/apk/release/app-release.apk /out/homebot.apk
    chown $(id -u):$(id -g) /out/homebot.apk /keys/homebot.jks"
echo "$version" > "$out/homebot.version"
chmod a+r "$out/homebot.apk" "$out/homebot.version"
echo "$out/homebot.apk ($version)"
