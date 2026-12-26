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
# pinned by content: to move to a newer image or Go, change the digest or the version with its SHA-256 from go.dev/dl
image=ghcr.io/cirruslabs/android-sdk:35@sha256:c724009e305b4607157287624033ab97f319af44c244bfc9f73b6293f3bb01b9
go=1.25.5
go_sha256=9e9b755d63b36acf30c12a9a3fc379243714c1c6d3dd72861da637f336ebb35b
docker run --rm -v "$here/tailnet":/src:ro -v "$here/app/libs":/out \
  -v "homebot-go-$go":/opt/go -v homebot-gomod:/root/go/pkg/mod -v homebot-gocache:/root/.cache -v homebot-ndk:/opt/android-sdk-linux/ndk \
  "$image" sh -ec "
    [ -x /opt/go/bin/go ] || {
      curl -fsSL -o /tmp/go.tar.gz https://go.dev/dl/go$go.linux-amd64.tar.gz
      echo '$go_sha256  /tmp/go.tar.gz' | sha256sum -c - >/dev/null
      tar -xzf /tmp/go.tar.gz -C /opt/go --strip-components=1
    }
    export PATH=/opt/go/bin:/root/go/bin:\$PATH GOTOOLCHAIN=auto
    [ -d \$ANDROID_HOME/ndk/27.2.12479018 ] || yes | sdkmanager 'ndk;27.2.12479018' >/dev/null
    cp -r /src /build && cd /build
    go install golang.org/x/mobile/cmd/gomobile@v0.0.0-20261210021432-8278c22f72ca golang.org/x/mobile/cmd/gobind@v0.0.0-20261210021432-8278c22f72ca
    ANDROID_NDK_HOME=\$ANDROID_HOME/ndk/27.2.12479018 gomobile bind -target=android/arm64 -androidapi 29 -ldflags='-s -w' -o /out/tailnet.aar .
    rm -f /out/tailnet-sources.jar; chown $(id -u):$(id -g) /out/tailnet.aar"
version=$(sed -n "s/.*versionName '\(.*\)'.*/\1/p" "$here/app/build.gradle")
KEY_PASSWORD=$(cat "$keys/password") docker run --rm -e KEY_PASSWORD \
  -v "$here":/src:ro -v "$out":/out -v "$keys":/keys -v homebot-gradle:/root/.gradle \
  "$image" sh -ec "
    [ -f /keys/homebot.jks ] || keytool -genkeypair -keystore /keys/homebot.jks -alias homebot -keyalg RSA -keysize 4096 \
      -validity 36500 -storepass \"\$KEY_PASSWORD\" -keypass \"\$KEY_PASSWORD\" -dname CN=Homebot
    cp -r /src /build && cd /build && rm -rf out app/build .gradle
    ./gradlew --no-daemon -q testReleaseUnitTest lintRelease assembleRelease
    cp app/build/outputs/apk/release/app-release.apk /out/homebot.apk
    chown $(id -u):$(id -g) /out/homebot.apk /keys/homebot.jks"
echo "$version" > "$out/homebot.version"
chmod a+r "$out/homebot.apk" "$out/homebot.version"
echo "$out/homebot.apk ($version)"
