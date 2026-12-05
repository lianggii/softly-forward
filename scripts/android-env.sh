#!/usr/bin/env bash

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  printf 'Source this file in your terminal: source scripts/android-env.sh\n' >&2
  exit 2
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$ANDROID_HOME}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/29.0.14206865}"
export JAVA_HOME="${JAVA_HOME:-$HOME/Android/jdk21}"
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export PATH="$CARGO_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$JAVA_HOME/bin:$PATH"

if [[ ! -x "$JAVA_HOME/bin/java" ]]; then
  printf 'JDK 21 not found at %s. Set JAVA_HOME to your installed JDK 21.\n' "$JAVA_HOME" >&2
  return 1
fi

if [[ ! -x "$ANDROID_HOME/platform-tools/adb" || ! -d "$NDK_HOME" ]]; then
  printf 'Android SDK or NDK not found under %s. Set ANDROID_HOME and NDK_HOME.\n' "$ANDROID_HOME" >&2
  return 1
fi
