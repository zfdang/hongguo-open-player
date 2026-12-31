#!/usr/bin/env bash
set -euo pipefail

# Build a minimal static FFmpeg with the ByteVC2 patch for Linux (x64 / arm64).
# Mirrors scripts/build-bytevc2.sh but adapts the toolchain for Linux hosts.
root=$(cd "$(dirname "$0")/.." && pwd)
work=${WORK_DIR:-$(mktemp -d)}
trap 'rm -rf "$work"' EXIT
ffmpeg_commit=f6e945886e17c2cf882143bd98222b1bd66ffe28
x264_commit=b35605ace3ddf7c1a5d67a2eb553f034aef41d55
prefix="$work/x264-install"
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) echo 'Unsupported architecture' >&2; exit 1 ;; esac
suffix=

jobs=$(nproc)
[ "$jobs" -gt 4 ] && jobs=4

echo "==> 构建 x264 (static, no-asm) arch=$arch jobs=$jobs"
curl -fsSL "https://github.com/mirror/x264/archive/${x264_commit}.tar.gz" -o "$work/x264.tar.gz"
mkdir "$work/x264"
tar -xzf "$work/x264.tar.gz" -C "$work/x264" --strip-components=1
(cd "$work/x264" && ./configure --prefix="$prefix" --enable-static --disable-cli --disable-asm && make -j"$jobs" && make install)

echo "==> 下载并打补丁 jellyfin-ffmpeg"
curl -fsSL "https://codeload.github.com/jellyfin/jellyfin-ffmpeg/tar.gz/${ffmpeg_commit}" -o "$work/ffmpeg.tar.gz"
mkdir "$work/ffmpeg"
tar -xzf "$work/ffmpeg.tar.gz" -C "$work/ffmpeg" --strip-components=1
cd "$work/ffmpeg"
patch -p1 < "$root/vendor/bytevc2/0001-add-bvc2-decoder.patch"

echo "==> 配置并编译 ffmpeg"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
./configure --disable-everything --disable-doc --disable-debug --disable-autodetect --disable-asm \
  --disable-ffplay --disable-ffprobe --enable-ffmpeg --enable-static --disable-shared \
  --enable-protocol=file,pipe --enable-demuxer=mov --enable-muxer=mp4 \
  --enable-decoder=bvc2,hevc,aac --enable-parser=hevc --enable-encoder=libx264,aac --enable-libx264 \
  --enable-filter=scale,format,aresample --enable-gpl --enable-version3 \
  --pkg-config-flags=--static
make -j"$jobs" "ffmpeg$suffix"
./ffmpeg$suffix -hide_banner -decoders 2>&1 | grep -q ' bvc2 '
./ffmpeg$suffix -hide_banner -decoders 2>&1 | grep -q ' hevc '
./ffmpeg$suffix -hide_banner -encoders 2>&1 | grep -q ' libx264 '
mkdir -p "$root/build/bytevc2/$arch"
cp "ffmpeg$suffix" "$root/build/bytevc2/$arch/ffmpeg$suffix"
chmod +x "$root/build/bytevc2/$arch/ffmpeg$suffix"
echo "==> 完成: $root/build/bytevc2/$arch/ffmpeg$suffix"
