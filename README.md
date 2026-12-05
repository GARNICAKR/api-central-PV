# API central de SuperPaty

Base independiente para el futuro servidor central. Incluye acceso para
administradores remotos, réplicas de consulta y solicitudes experimentales de
cambio de productos. No debe exponerse públicamente.

## Desarrollo

Requiere Node.js 22.12 o superior y una instancia de MongoDB accesible. Utiliza
una base de datos central independiente, no la base de datos del punto de venta.

```sh
npm install
cp .env.example .env
# Ajustar MONGODB_URL en .env si es necesario.
npm run dev
```

Por defecto escucha solo en `127.0.0.1:3001`. La configuración de ejemplo no
incluye credenciales y `.env` no debe subirse al repositorio.

- `npm run dev` usa Nodemon para reiniciar al modificar archivos de `src` o
  `.env`. En `NODE_ENV=development`, la API registra método, ruta reconocida,
  estado y duración de cada petición; no registra cuerpos, consultas ni tokens.
- La configuración de ejemplo usa `ALLOWED_ORIGINS=*` **solo para desarrollo**.
  Cualquier página puede llamar a la API desde el navegador; CORS no sustituye
  la autenticación. El servidor rechaza `*` si `NODE_ENV` no es `development`.
- Para producción, define los orígenes permitidos explícitamente, separados por
  comas, por ejemplo `ALLOWED_ORIGINS=https://admin.ejemplo.com`.

- `GET /health/live`: el proceso HTTP responde.
- `GET /health/ready`: devuelve 200 si MongoDB está conectado y 503 si no.
- `npm test`: pruebas sin dependencia de un servidor MongoDB.

La aplicación no inicia si faltan la URL de MongoDB o la conexión inicial.
Para incluir la prueba de integración, utiliza una instancia MongoDB de prueba:

```sh
TEST_MONGO_URL=mongodb://127.0.0.1:27017 npm test
```

La prueba crea y elimina una base temporal con un nombre aleatorio.

## Administradores remotos

Las cuentas remotas son independientes de los usuarios del punto de venta.
Para crear un administrador, configura primero la base central y ejecuta en una
terminal interactiva:

```sh
npm run create-admin
```

El comando solicita un identificador de tienda, un usuario y una contraseña
de al menos 12 caracteres; la contraseña no se muestra en pantalla.
El identificador de tienda y el usuario admiten letras, números, guiones y
guiones bajos (hasta 64 caracteres). Guarda el identificador de tienda para
usarlo al iniciar sesión. No es todavía un registro completo de tiendas.

- `POST /auth/login`: recibe JSON con `storeId`, `username` y `password`;
  devuelve un token de sesión, su vencimiento y el usuario.
- `GET /auth/me`: consulta la sesión con `Authorization: Bearer <token>`.
- `POST /auth/logout`: invalida la sesión con el mismo encabezado.

Las sesiones duran ocho horas y se invalidan cuando la cuenta se desactiva.
Los tokens se guardan como hashes; la contraseña se almacena con scrypt y sal.
El límite de intentos actual es por proceso y está pensado solo para desarrollo:
no reemplaza los controles distribuidos necesarios para producción.

## Réplica de productos para desarrollo

Usa bases MongoDB separadas para la tienda y la API central. La sincronización
solo se activa al configurar ambas variables en el `.env` central:

```env
SYNC_STORE_ID=tienda-prueba
SYNC_SECRET=REEMPLAZAR_POR_UNA_CLAVE_ALEATORIA
ALLOWED_ORIGINS=*
```

Genera una clave de 32 bytes mediante `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.
Coloca la misma clave en la API local, mantenla privada y no la subas a Git.
El identificador debe coincidir con la tienda del administrador remoto. Cambia
`ALLOWED_ORIGINS` si deseas limitar las pruebas a orígenes concretos; se admiten
varios separados por comas. Si no se configura, no se permiten orígenes.

La sincronización local requiere Node.js 18 o superior. En el `.env` de
`api-SuperPaty` agrega:

```env
CENTRAL_SYNC_URL=http://127.0.0.1:3001
CENTRAL_SYNC_SECRET=LA_MISMA_CLAVE_ALEATORIA
```

Reinicia ambas API. La API local intentará enviar el catálogo completo cada
60 segundos, también después de un error, sin cambiar productos locales.
Incluye altas, ediciones, existencias y eliminaciones. El servidor central
asigna secuencias para que una copia anterior no sobrescriba otra ya recibida.
La fecha mostrada es la recepción de la copia en el servidor central; no
demuestra que la tienda siga conectada ni que todos los datos se hayan leído
en un único instante.

La copia está limitada a 20 000 productos y una solicitud JSON de 4 MB;
si se excede el límite o hay datos inválidos, se informa en el registro local
y se conserva la copia anterior. La réplica copia el texto del campo de imagen
sin convertirlo (hasta 2048 caracteres); no sube ni copia los archivos.
La app intenta cargar directamente la dirección recibida y muestra un ícono
si no carga. Las rutas locales deben ser accesibles desde el dispositivo y el
navegador puede bloquear HTTP si la app usa HTTPS.
No guardes credenciales en el valor de imagen: el
texto se entrega a los usuarios autenticados de la tienda.
Cada producto sincronizado incluye una revisión: los productos antiguos sin
ese campo se consideran revisión cero. La revisión aumenta al editar un
producto desde la caja, aunque el cambio no sea de precio; así una futura
solicitud móvil podrá detectar que se trabajó con datos anteriores.
Esta implementación usa una sola credencial y tienda configurada, y está
orientada a pruebas locales; aún no implementa registro de dispositivos,
sincronización incremental ni operación de varias tiendas.

- `GET /catalog/products`: consulta con la sesión remota; solo devuelve el
  catálogo de la tienda de esa cuenta.
- Los endpoints `/catalog/sync/begin` y `/catalog/sync/snapshot` requieren una
  credencial de sincronización distinta de las sesiones de los usuarios.

Para conexiones fuera de localhost se exige HTTPS; no uses HTTP para transmitir
credenciales por la red. Una aplicación en otro dispositivo necesitará una URL
HTTPS accesible y un origen expresamente permitido.

## Envío experimental de movimientos de productos

### Sincronización incremental de prueba

Existe un modo opcional para usar copia inicial, movimientos cada 15 minutos,
conciliación completa cada 12 horas y solicitudes manuales consultadas cada
30 segundos. Ambas bases MongoDB deben ser replica sets con transacciones y
confirmación `majority`; usa una sola instancia de la API local por tienda.
Requiere que ambas API estén actualizadas. **No se activa automáticamente.**

En la API local, junto con las variables de conexión central, configura:

```env
PRODUCT_OUTBOX_ENABLED=true
PRODUCT_OUTBOX_STORE_ID=tienda-prueba
INCREMENTAL_SYNC_ENABLED=true
```

El identificador debe coincidir con `SYNC_STORE_ID`. Reinicia primero la central
y después la API local. Al iniciar, se envía una copia consistente inicial; el
botón de la app solo acepta solicitudes después de esa copia. Las solicitudes
quedan pendientes si la tienda está desconectada. La app actualiza el estado
mientras espera y vuelve a consultar el catálogo cuando se atiende. Cada 12
horas se envía una copia completa, no una comparación ligera.

Los cambios de existencias por ventas, compras, devoluciones, lotes o mermas
**no generan movimientos incrementales por defecto** y pueden tardar hasta la
próxima conciliación en aparecer. Las ventas nuevas, devoluciones, compras,
operaciones directas de lotes y mermas tienen
opciones experimentales independientes indicadas abajo. La imagen sigue siendo solo texto, no un archivo
copiado. Los movimientos antiguos pendientes se integran en la copia inicial;
no se reconstruyen sus valores históricos.

La sincronización de ventas está en preparación. La central dispone de
`POST /sales/sync/begin`, `PUT /sales/sync/snapshot`,
`POST /sales/sync/movements` y `GET /sales`. Los tres primeros requieren la
credencial de sincronización de la tienda; el último requiere sesión remota y
solo muestra los últimos 30 días de esa tienda. Solo se admiten fecha, total,
método de pago y productos (nombre, cantidad y precio de venta), sin datos de
clientes ni recetas. Se registran localmente las bajas de
ventas cuando la cola de productos está activa; la captura de ventas nuevas,
incluidas las ventas con receta,
también puede probarse con `SALES_CREATE_OUTBOX_ENABLED=true` en la API local,
junto con la cola de productos y MongoDB replica set. Esta opción está desactivada
por defecto y no debe usarse en producción. Para probar también el envío, configura
`SALES_SYNC_ENABLED=true` junto con `SALES_CREATE_OUTBOX_ENABLED=true` y la
sincronización incremental. Al iniciar se envía una copia de los últimos 30 días;
se concilia cada 12 horas y los movimientos se envían cada 15 minutos o al atender
una solicitud manual. Una solicitud no se marca atendida si falla cualquiera de
los dos envíos. Reiniciar la API vuelve a tomar una copia inicial. No desactives
la captura mientras esté activo el envío. El protocolo es experimental: no
refleja ediciones de ventas realizadas por interfaces antiguas hasta la siguiente
conciliación, ni envía devoluciones como ventas. La aplicación móvil consulta la copia central en modo de
solo lectura y muestra si aún no se ha recibido una copia. Las copias usan un máximo
de 20 000 ventas y 4 MB por solicitud; los movimientos se envían en lotes de
100. Superar un límite produce un error; no se confirma una copia parcial.

Para probar la captura transaccional de existencias por devoluciones, configura
`REFUND_OUTBOX_ENABLED=true` en la API local junto con la cola de productos y un
replica set. La devolución y los movimientos se confirman juntos; si falta un
producto o promoción requerida, la devolución se rechaza. Los productos
personalizados no modifican existencias. Esta opción está desactivada por defecto
y no debe usarse en producción. No transmite ni muestra devoluciones en la app;
solo registra cambios de productos para el envío incremental ya existente.

Para probar la captura de mermas, configura `WASTE_OUTBOX_ENABLED=true` en la
API local junto con la cola de productos y un replica set. La merma, sus cambios
de existencias y el movimiento se confirman juntos. Está desactivada por defecto
y no debe usarse en producción.

Para probar altas y ediciones de compras y altas, ediciones y bajas directas de
lotes, activa respectivamente `PURCHASE_OUTBOX_ENABLED=true` y
`LOT_OUTBOX_ENABLED=true` en la API local junto con la cola de productos y un
replica set. Los documentos, existencias y movimientos se confirman juntos.
Cuando se cambia el producto asociado a un lote se ajustan los dos productos.
Estas opciones están desactivadas por defecto y no deben usarse en producción.
Eliminar una compra no modifica existencias, como en el comportamiento anterior.
Las ediciones locales de ventas siguen sin captura incremental y se reflejan en
la siguiente conciliación completa.

### Consultas administrativas

Para probar mermas, lotes con existencias, cortes, devoluciones y compras,
configura `REPORTS_SYNC_ENABLED=true` en la API local junto con la cola de
productos, `INCREMENTAL_SYNC_ENABLED=true` y MongoDB replica set. Está
desactivado por defecto y no debe usarse en producción. La tienda toma una copia
consistente al iniciar, aproximadamente cada 15 minutos y ante una solicitud
manual; si falla, conserva la copia anterior y no confirma esa solicitud.
La app muestra cuándo se capturó en la tienda y cuándo se recibió en la central.

La copia incluye hasta 365 días de mermas, cortes, devoluciones y compras, más
los cortes abiertos y todos los lotes con existencias. Los filtros de historial
empiezan en 30 días y admiten entre 1 y 365. Inventario bajo usa el catálogo
existente; su umbral inicial es 5 y es ajustable. Lotes usa 30 días inicialmente
y considera caducado un lote a partir de su fecha de caducidad. Los cortes
abiertos no muestran totales finales. En compras, el pago mostrado es el inicial
y no incluye abonos posteriores. No se envían clientes, empleados, imágenes ni
observaciones libres; se envían importes, productos y nombres de proveedores.
En cortes antiguos que no guardaron el importe de mermas se muestra «No disponible»
en lugar de interpretarlo como cero.

Se admiten hasta 20 000 registros por tipo y 4 MB por copia completa. Si se
excede un límite o hay datos inválidos, se informa en el registro local y la
central conserva la copia anterior; no se publica una copia parcial. Las
cuentas remotas solo acceden a la copia de su tienda. Desactivar la opción no
elimina copias ya recibidas. La fecha de recepción no garantiza que la tienda
siga conectada.

La versión anterior de la API local no puede seguir enviando copias después de
habilitar el protocolo incremental: la central las rechaza para proteger los
datos. No desactives la cola mientras esté habilitado el modo incremental y no
restaures una base antigua sin un procedimiento de recuperación; el protocolo
detecta secuencias incompatibles y deja de sincronizar en lugar de sobrescribir.
Si se exceden los límites de la copia o falla la conciliación, se registra el
error y se vuelve a intentar. Esta funcionalidad sigue siendo experimental.

### Edición experimental de productos

La app permite a un administrador solicitar cambios de nombre, código, categoría,
descripción, tipo y precios. Las existencias son de solo lectura y no se pueden
modificar imágenes. Los códigos duplicados y las categorías que no existen en la
tienda se rechazan. Para
que la tienda las procese, configura `PRICE_COMMANDS_ENABLED=true` en la API
local junto con la cola de productos y `INCREMENTAL_SYNC_ENABLED=true`.
La tienda consulta solicitudes cada 30 segundos aproximadamente. Una solicitud
permanece pendiente si está desconectada o deshabilitada; se confirma como
aplicada solo después de enviar el movimiento al catálogo central.
Si el producto o las existencias cambiaron, se rechaza sin modificarlo y la app
permite revisar los datos de la tienda antes de enviar una nueva solicitud.
Los campos editados se comparan también con los valores originales para detectar
cambios locales sin revisión. Los reintentos conservan el identificador de
solicitud para evitar duplicados. La eliminación no está disponible en la app.
Un administrador puede marcar un conflicto como revisado al abrirlo. Esta marca
se guarda para la tienda y no significa que el cambio se haya aplicado; puede
volver a consultar los datos y enviar una nueva solicitud por separado.
Al actualizar, inicia primero la nueva API central, después la API local y por
último la app: la central acepta solicitudes de precio del formato anterior.
La tienda envía una copia completa al actualizar el formato del catálogo para
incluir el tipo de los productos.
Las categorías se mantienen en una copia separada por tienda: la tienda envía
los nombres incluso si no tienen productos, y la app los consulta mediante
`GET /catalog/categories`. En el modo incremental se envían inicialmente,
cada 15 minutos y en las solicitudes manuales, que no se confirman si falla
ese envío. En el modo anterior se envían en cada ciclo. Las copias anteriores
no pueden sobrescribir una más reciente; las categorías eliminadas siguen
siendo rechazadas por la tienda al aplicar una edición.
Esta función requiere bases con transacciones y es únicamente para pruebas.

### Alta experimental de productos

Un administrador puede solicitar el alta con nombre, código, categoría,
descripción, tipo, precios y existencias iniciales; no se envía ninguna imagen.
La central guarda la solicitud y la tienda la procesa con
`PRICE_COMMANDS_ENABLED=true` y sincronización incremental. La tienda verifica
categoría y código y registra producto, movimiento y resultado en una
transacción. La central confirma el alta después del movimiento. Un reintento
con el mismo identificador no crea otro producto. Los códigos duplicados y las
categorías inexistentes se reportan como rechazados.

### Modo anterior

La API local registra movimientos en la misma transacción que las altas,
ediciones y eliminaciones realizadas desde su controlador de productos. La cola
está desactivada por defecto. **Es una implementación para pruebas locales:
no registra movimientos de existencias por ventas, devoluciones, lotes o
mermas y todavía no admite cambios desde el móvil. No habilitar en producción.**

Para pruebas aisladas en una API local conectada a un replica set, configurar:

```env
PRODUCT_OUTBOX_ENABLED=true
PRODUCT_OUTBOX_STORE_ID=tienda-prueba
```

Configura también `CENTRAL_SYNC_URL` y `CENTRAL_SYNC_SECRET` como se indica
arriba. El identificador debe coincidir con `SYNC_STORE_ID` en la API central:
si no coincide, se rechaza la sincronización antes de enviar el catálogo. La API
local debe poder usar transacciones MongoDB con confirmación `majority`. Si
está activado sin un replica set operativo, o falla el registro, la operación
de alta, edición o eliminación se rechaza; la configuración debe prepararse
y probarse antes de habilitarla en una tienda.
Cada 60 segundos la API local selecciona hasta 100 movimientos pendientes,
envía primero la copia completa del catálogo y luego los movimientos. La API
central confirma sus identificadores después de guardarlos y la API local los
marca como `sincronizado`. Un error deja los movimientos pendientes para el
siguiente intento. Si se pierde la respuesta, la central reconoce el mismo
identificador y contenido sin crear un segundo registro. Un identificador
reutilizado con contenido distinto produce un error; se informa en el registro
de la API local.

Los movimientos nuevos incluyen en la base local una secuencia y, para altas
y ediciones, los valores del producto después del cambio. Todavía se envían
únicamente sus metadatos: la copia completa, no los movimientos, actualiza el
catálogo remoto. Los movimientos antiguos pueden no incluir los datos nuevos.
No se puede reconstruir el historial de precios ni aplicar cada cambio
individualmente en la central. Los movimientos
confirmados permanecen guardados en ambas bases y todavía no hay política de
limpieza ni pantalla para consultarlos. La réplica completa conserva sus límites
de tamaño y no es una instantánea transaccional del catálogo; si falla, los
movimientos no se confirman. Se recomienda una sola instancia de la API local
por tienda.

El endpoint `POST /catalog/sync/movements` requiere la credencial de la tienda,
comprueba su identificador y acepta lotes de hasta 100 movimientos. No expone
estos registros a la app móvil.

Para ejecutar las pruebas de la API local, apunta exclusivamente a un MongoDB
de prueba configurado como replica set:

```sh
TEST_MONGO_URL='mongodb://127.0.0.1:27017/?replicaSet=rs0' node --test test/product-outbox.test.js test/product-outbox.integration.test.js test/product-delivery.test.js test/product-delivery.integration.test.js
```

Ejecuta el comando desde `api-SuperPaty`. La prueba de entrega necesita tener
el proyecto `api-central-SuperPaty` y sus dependencias como carpeta vecina.
Estas pruebas crean y eliminan bases temporales independientes.

## Despliegue futuro

Para acceso remoto, configurar HTTPS mediante un proxy inverso o plataforma
gestionada con certificados válidos. Antes de publicar la API hay que implementar
y verificar autenticación, autorización por negocio y sucursal, protección de
credenciales, límites de acceso y controles de operación. La sincronización
de cambios desde el móvil debe diseñarse con operaciones persistentes, reintentos,
idempotencia y manejo de conflictos; este proyecto todavía no implementa esas
garantías para modificaciones.
