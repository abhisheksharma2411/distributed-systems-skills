"""Admin API for the product catalogue (Django REST framework)."""

from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import Product
from .serializers import ProductSerializer


@api_view(["GET", "PUT"])
def product_detail(request, pk):
    product = Product.objects.get(pk=pk)
    if request.method == "GET":
        response = Response(ProductSerializer(product).data)
        # W/ because the serializer output is not byte-stable across releases.
        response["ETag"] = f'W/"{hash(str(ProductSerializer(product).data))}"'
        return response
    serializer = ProductSerializer(product, data=request.data)
    serializer.is_valid(raise_exception=True)
    serializer.save()
    return Response(serializer.data)


@api_view(["PATCH"])
def product_settings(request, pk):
    product = Product.objects.get(pk=pk)
    product.settings = {**product.settings, **request.data}
    product.save()
    return Response(product.settings)
