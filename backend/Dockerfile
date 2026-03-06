FROM python:3.12-slim

# cifs-utils for mounting SMB shares, util-linux for findmnt
RUN apt-get update && apt-get install -y --no-install-recommends \
    cifs-utils \
    util-linux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

# Data dir for encrypted share store + key
RUN mkdir -p /data /mnt/shares

EXPOSE 5000

# Must run as root so it can call mount/umount
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--workers", "1", "--timeout", "120", "app:app"]
