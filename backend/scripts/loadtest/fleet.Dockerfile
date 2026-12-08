# The image agent_fleet.py runs in when it must run next to the server (run_fleet.sh, FLEET=...):
#   docker build -t sprintable-fleet -f fleet.Dockerfile .
FROM python:3.12-slim
RUN pip install --no-cache-dir "httpx>=0.27"
