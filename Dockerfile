FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=4173

WORKDIR /app
COPY src/ /app/src/
COPY data/demo.csv data/dividends.csv data/logo.svg data/favicon.png data/apple-touch-icon.png data/icon-512.png /app/data/

WORKDIR /app/src
EXPOSE 4173
CMD ["python3", "server.py"]
