#!/bin/bash

# You must have the local server running for this to work.
echo "Testing /api/user/check-status (No Token)"
curl -v -X POST http://localhost:3000/api/user/check-status \
    -H "Content-Type: application/json" \
    -d '{"mobile_number":"917984347387"}'

echo -e "\n\nTesting /api/user/member-name (Needs Token)"
# Get token first
RESPONSE=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email_or_mobile":"taksh@example.com", "password":"password123"}')
TOKEN=$(echo $RESPONSE | jq -r '.data.token')

if [ -z "$TOKEN" ] || [ "$TOKEN" == "null" ]; then
    echo "Failed to get token! Ensure local DB has taksh@example.com."
else
    curl -v -X POST http://localhost:3000/api/user/member-name \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer $TOKEN" \
        -d '{"mobile_number":"917984347387"}'
fi

