#!/bin/sh
# 构建「更新器.exe」：Win32 单文件，隐藏调用 updater.ps1 -Force
set -e
cd "$(dirname "$0")"

CC=x86_64-w64-mingw32-gcc
RC=x86_64-w64-mingw32-windres
OUT=../../dist/更新器.exe

mkdir -p ../../dist

$RC icon.rc -O coff -o icon.o
$CC main.c icon.o -o "$OUT" \
    -mwindows -O2 -s -Wall -Wextra \
    -luser32 -lkernel32
rm -f icon.o

echo "built: $OUT"
ls -l "$OUT"
