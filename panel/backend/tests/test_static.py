import pytest


def test_spa_fallback_serves_index_html(client):
    response = client.get("/dashboard/settings")

    assert response.status_code == 200
    assert response.text == "<!DOCTYPE html><html><body>panel</body></html>"
    assert response.headers.get("cache-control") == "no-cache"


@pytest.mark.parametrize("path", ["/", "/index.html", "/login"])
def test_index_html_responses_disable_heuristic_caching(client, path):
    response = client.get(path)

    assert response.status_code == 200
    assert response.headers.get("cache-control") == "no-cache"


def test_existing_static_file_is_served(client):
    response = client.get("/app.js")

    assert response.status_code == 200
    assert response.text == "// panel-app"
    assert response.headers.get("cache-control") is None


def test_unknown_api_route_returns_404_json(client):
    response = client.get("/api/unknown")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert "detail" in response.json()


@pytest.mark.parametrize("path", ["/api", "/api/"])
def test_api_root_returns_404_json(client, path):
    response = client.get(path)

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert "detail" in response.json()
