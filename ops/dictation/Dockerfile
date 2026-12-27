FROM python:3.12-slim
COPY wheels/ /wheels/
RUN python -m pip install --no-index --no-cache-dir /wheels/*.whl
COPY service.py /service.py
USER 65534:65534
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
HEALTHCHECK --interval=20s --timeout=3s --start-period=30s CMD ["python","-c","import urllib.request;urllib.request.urlopen('http://127.0.0.1:8090/health', timeout=2)"]
CMD ["python","-B","/service.py"]
