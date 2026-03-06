# Certificate files go here

Place your certificate files in this directory:

  certs/
  ├── server.crt   ← your certificate (or full chain: cert + intermediates)
  └── server.key   ← your private key

Then update docker-compose.yml if you used different filenames —
look for the CERT_FILE and KEY_FILE environment variables under the frontend service.

IMPORTANT: Never commit these files to version control.
           Add `certs/*.crt` and `certs/*.key` to your .gitignore.
