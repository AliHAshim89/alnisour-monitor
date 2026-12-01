FROM python:3.12-slim
RUN useradd -m -u 1000 user
WORKDIR /app
COPY --chown=user . /app
RUN mkdir -p /app/data && chown -R user /app
USER user
ENV NETMONITOR_ROLE=server PYTHONUNBUFFERED=1
EXPOSE 8080
CMD ["python", "server.py"]
