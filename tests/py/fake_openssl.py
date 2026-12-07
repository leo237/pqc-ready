#!/usr/bin/env python3
"""A stand-in for `openssl` used by test_probe.py. It makes no network calls.

Its s_client output copies real OpenSSL 3.5 `-brief` output (captured 2026-12-07).
OpenSSL prints `Negotiated TLS1.3 group:` only for KEM groups. Classical groups
appear as a `Peer Temp Key:` line.

The host name picks the behavior:
  hybrid*   TLS 1.3, X25519MLKEM768
  classic*  TLS 1.3, X25519           (Peer Temp Key: X25519, 253 bits)
  p256*     TLS 1.3, secp256r1        (Peer Temp Key: ECDH, prime256v1, 256 bits)
  tls12*    TLS 1.2, X25519
  rsa*      TLS 1.2, static RSA key exchange (no temp key line)
  badcert*  certificate verification fails
  slow*     never answers (the probe's timeout fires)
  refused*  connection refused

FAKE_NO_MLKEM=1 makes `list -kem-algorithms` omit ML-KEM.
FAKE_LOG=path appends each call's argv and stdin as one JSON line.
"""
import json
import os
import sys
import time

args = sys.argv[1:]
stdin = sys.stdin.read() if args[:1] == ["s_client"] else ""
if os.environ.get("FAKE_LOG"):
    with open(os.environ["FAKE_LOG"], "a") as log:
        log.write(json.dumps({"argv": args, "stdin": stdin}) + "\n")

if args[:2] == ["list", "-kem-algorithms"]:
    if os.environ.get("FAKE_NO_MLKEM"):
        print("  { 1.2.840.113549.1.1.1, 2.5.8.1.1, RSA, rsaEncryption } @ default")
    else:
        print("  X25519MLKEM768 @ default\n  SecP256r1MLKEM768 @ default")
    sys.exit(0)

if args[:1] != ["s_client"]:
    sys.exit(1)

host = args[args.index("-servername") + 1]
err = sys.stderr.write

if host.startswith("slow"):
    time.sleep(30)
    sys.exit(1)
if host.startswith("refused"):
    err(f"{host}:443: Connection refused\n")
    err("40AC604BF87F0000:error:8000003D:system library:BIO_connect:Connection refused:crypto/bio/bio_sock2.c:178:calling connect()\n")
    sys.exit(1)

err("Connecting to 10.0.0.1\n")
if host.startswith("badcert"):
    err("depth=0 CN = badcert.example\nverify error:num=10:certificate has expired\nnotAfter=Apr 12 23:59:59 2015 GMT\n")
    err("40AC604BF87F0000:error:0A000086:SSL routines:tls_post_process_server_certificate:certificate verify failed:ssl/statem/statem_clnt.c:2125:\n")
    sys.exit(1)

err("CONNECTION ESTABLISHED\n")
if host.startswith("hybrid"):
    err("Protocol version: TLSv1.3\nCiphersuite: TLS_AES_256_GCM_SHA384\nPeer certificate: CN=hybrid.example\n"
        "Hash used: SHA256\nSignature type: ecdsa_secp256r1_sha256\nVerification: OK\n"
        "Negotiated TLS1.3 group: X25519MLKEM768\n")
elif host.startswith("classic"):
    err("Protocol version: TLSv1.3\nCiphersuite: TLS_AES_256_GCM_SHA384\nPeer certificate: CN=classic.example\n"
        "Hash used: SHA256\nSignature type: ecdsa_secp256r1_sha256\nVerification: OK\n"
        "Peer Temp Key: X25519, 253 bits\n")
elif host.startswith("p256"):
    err("Protocol version: TLSv1.3\nCiphersuite: TLS_AES_256_GCM_SHA384\nPeer certificate: CN=p256.example\n"
        "Hash used: SHA256\nSignature type: ecdsa_secp256r1_sha256\nVerification: OK\n"
        "Peer Temp Key: ECDH, prime256v1, 256 bits\n")
elif host.startswith("tls12"):
    err("Protocol version: TLSv1.2\nCiphersuite: ECDHE-RSA-AES256-GCM-SHA384\nPeer certificate: CN=tls12.example\n"
        "Hash used: SHA256\nSignature type: rsa_pss_rsae_sha256\nVerification: OK\n"
        "Supported Elliptic Curve Point Formats: uncompressed:ansiX962_compressed_prime:ansiX962_compressed_char2\n"
        "Peer Temp Key: X25519, 253 bits\n")
elif host.startswith("rsa"):
    err("Protocol version: TLSv1.2\nCiphersuite: AES128-SHA\nPeer certificate: CN=rsa.example\n"
        "Hash used: SHA256\nSignature type: rsa_pkcs1_sha256\nVerification: OK\n")
else:
    sys.exit(1)
err("DONE\n")
