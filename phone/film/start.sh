#!/usr/bin/env bash
# The whole app on port 8080, then the film. $1: the phone app, in phone/
cd "$(dirname "$0")/../.."
node server/index.js > phone/out/server.txt 2>&1 & SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
for _ in $(seq 40); do curl -s -o /dev/null localhost:8080/ && break; sleep 1; done
bash phone/film/film.sh "$1"
