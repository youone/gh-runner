DRY RUN
=============

helm template github-runner .helm/ --namespace github-runner --set image.repository=tamfrost/gh-runner --set image.tag=latest --set ingress.enabled=true --set ingress.hosts[0].host=dspdf.sys.utv --set ingress.hosts[0].paths[0].path=/ghrunners --set ingress.hosts[0].paths[0].pathType=Prefix --set envFrom[0].secretRef.name=github-runner-secrets

CREATE SECRET
=============

kubectl create namespace github-runner
kubectl create secret generic github-runner-secrets \
  -n github-runner \
  --from-env-file=../.env

REMOVE SECRET
=============

kubectl delete secret github-runner-secrets -n github-runner

INSTALL WITH HELM
==================

helm install github-runner .helm/ \
  --namespace github-runner \
  --set image.repository=tamfrost/gh-runner \
  --set image.tag=latest \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=dspdf.sys.utv \
  --set ingress.hosts[0].paths[0].path=/ghrunners \
  --set ingress.hosts[0].paths[0].pathType=Prefix \
  --set envFrom[0].secretRef.name=github-runner-secrets

UNINSTALL WITH HELM
==================

helm uninstall github-runner

DEPLOY ARGOCD APPLICATION
==================

kubectl apply -f .helm/argocd/application.yaml

# Manual sync (if auto-sync is disabled)
kubectl -n argocd patch application github-runner-service \
  -p '{"operation":{"sync":{"revision":"main"}}}' \
  --type merge

REMOVE ARGOCD APPLICATION
==================

kubectl delete -f .helm/argocd/application.yaml