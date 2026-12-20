#include <QtWaylandClient/private/qwaylandabstractdecoration_p.h>
#include <QtWaylandClient/private/qwaylanddecorationplugin_p.h>
#include <QtWaylandClient/private/qwaylandwindow_p.h>

#include <QtCore/QElapsedTimer>
#include <QtCore/QMargins>
#include <QtCore/QRectF>
#include <QtGui/QColor>
#include <QtGui/QCursor>
#include <QtGui/QFont>
#include <QtGui/QFontMetrics>
#include <QtGui/QGuiApplication>
#include <QtGui/QPainter>
#include <QtGui/QPainterPath>
#include <QtGui/QPalette>
#include <QtGui/QPen>
#include <QtGui/QWindow>
#include <qpa/qwindowsysteminterface.h>

#include <cmath>

namespace {

constexpr int TITLEBAR_HEIGHT = 32;
constexpr int BORDER_WIDTH = 3;
constexpr int TOP_RESIZE_EDGE_PX = 4;
constexpr int CORNER_RESIZE_PX = 10;
constexpr int BUTTON_DIAMETER = 14;
constexpr int BUTTON_HIT_SIZE = 24;
constexpr int BUTTON_SPACING = 6;
constexpr int BUTTON_RIGHT_MARGIN = 10;
constexpr qint64 DOUBLE_CLICK_MS = 400;

enum class TitleButton {
    None,
    Close,
    Maximize,
    Minimize,
};

enum class HideMode {
    Maximized,
    Always,
    Never,
};

HideMode resolveHideMode()
{
    const QByteArray raw = qgetenv("MMS_QT_HIDE_MODE").trimmed().toLower();
    if (raw == "always")
        return HideMode::Always;
    if (raw == "never")
        return HideMode::Never;
    return HideMode::Maximized;
}

class MmsAutohideDecoration : public QtWaylandClient::QWaylandAbstractDecoration
{
    Q_OBJECT

public:
    MmsAutohideDecoration()
        : m_hideMode(resolveHideMode())
    {
    }

    QMargins margins(MarginsType marginsType = Full) const override
    {
        if (marginsType == ShadowsOnly || isHidden())
            return QMargins(0, 0, 0, 0);

        return QMargins(BORDER_WIDTH, TITLEBAR_HEIGHT, BORDER_WIDTH, BORDER_WIDTH);
    }

protected:
    void paint(QPaintDevice *device) override
    {
        if (isHidden() || !device)
            return;

        QWindow *win = window();
        if (!win)
            return;

        const bool active = win->isActive();
        const QColor bgColor = active ? QColor(0x29, 0x2c, 0x3c) : QColor(0x23, 0x26, 0x34);
        const QColor borderColor = active ? QColor(0x41, 0x45, 0x59) : QColor(0x36, 0x3a, 0x4f);
        const QColor titleColor = active ? QColor(0xc6, 0xd0, 0xf5) : QColor(0x83, 0x8b, 0xa7);
        const QColor mutedDot(0x51, 0x57, 0x6d);
        const QColor glyphColor(0x23, 0x26, 0x34);

        const qreal dpr = device->devicePixelRatioF() > 0.0 ? device->devicePixelRatioF() : 1.0;
        const int w = qRound(device->width() / dpr);
        const int h = qRound(device->height() / dpr);

        QPainter p(device);
        p.setRenderHint(QPainter::Antialiasing, true);

        // Titlebar background
        p.fillRect(QRect(0, 0, w, TITLEBAR_HEIGHT), bgColor);

        // Subtle side/bottom borders
        p.fillRect(QRect(0, TITLEBAR_HEIGHT, BORDER_WIDTH, h - TITLEBAR_HEIGHT), borderColor);
        p.fillRect(QRect(w - BORDER_WIDTH, TITLEBAR_HEIGHT, BORDER_WIDTH, h - TITLEBAR_HEIGHT), borderColor);
        p.fillRect(QRect(0, h - BORDER_WIDTH, w, BORDER_WIDTH), borderColor);

        // Hairline separator under titlebar
        p.setPen(QPen(borderColor, 1));
        p.drawLine(0, TITLEBAR_HEIGHT - 1, w, TITLEBAR_HEIGHT - 1);

        // Compute right-aligned buttons
        const QRectF closeRect = buttonRect(TitleButton::Close, w);
        const QRectF maxRect = buttonRect(TitleButton::Maximize, w);
        const QRectF minRect = buttonRect(TitleButton::Minimize, w);

        int rightReserved = BUTTON_RIGHT_MARGIN;
        if (!minRect.isNull())
            rightReserved = w - static_cast<int>(minRect.left()) + 10;
        else if (!maxRect.isNull())
            rightReserved = w - static_cast<int>(maxRect.left()) + 10;
        else if (!closeRect.isNull())
            rightReserved = w - static_cast<int>(closeRect.left()) + 10;

        // Centered window title
        const QString title = win->title();
        if (!title.isEmpty()) {
            QFont font = QGuiApplication::font();
            font.setBold(true);
            p.setFont(font);
            p.setPen(titleColor);

            const int horizontalPad = qMax(rightReserved, 16);
            const QRect titleArea(horizontalPad, 0, qMax(0, w - 2 * horizontalPad), TITLEBAR_HEIGHT);
            if (titleArea.width() > 16) {
                const QFontMetrics fm(font);
                const QString elided = fm.elidedText(title, Qt::ElideRight, titleArea.width());
                p.drawText(titleArea, Qt::AlignCenter | Qt::TextSingleLine, elided);
            }
        }

        // Draw circular window control buttons
        auto drawButton = [&](TitleButton btn, const QRectF &hitRect, const QColor &activeColor) {
            if (hitRect.isNull())
                return;

            const bool hovered = (m_hoveredButton == btn);
            const QColor fill = active ? activeColor : (hovered ? activeColor : mutedDot);

            const QRectF dotRect(
                hitRect.center().x() - BUTTON_DIAMETER / 2.0,
                hitRect.center().y() - BUTTON_DIAMETER / 2.0,
                BUTTON_DIAMETER,
                BUTTON_DIAMETER
            );

            p.setPen(Qt::NoPen);
            p.setBrush(fill);
            p.drawEllipse(dotRect);

            if (hovered) {
                QPen glyphPen(glyphColor, 1.5, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin);
                p.setPen(glyphPen);
                p.setBrush(Qt::NoBrush);
                const QPointF c = dotRect.center();
                const qreal r = 3.0;

                if (btn == TitleButton::Close) {
                    p.drawLine(QPointF(c.x() - r, c.y() - r), QPointF(c.x() + r, c.y() + r));
                    p.drawLine(QPointF(c.x() + r, c.y() - r), QPointF(c.x() - r, c.y() + r));
                } else if (btn == TitleButton::Maximize) {
                    p.drawRect(QRectF(c.x() - r, c.y() - r, r * 2.0, r * 2.0));
                } else if (btn == TitleButton::Minimize) {
                    p.drawLine(QPointF(c.x() - r, c.y()), QPointF(c.x() + r, c.y()));
                }
            }
        };

        drawButton(TitleButton::Minimize, minRect, QColor(0xee, 0xd4, 0x9f));
        drawButton(TitleButton::Maximize, maxRect, QColor(0xa6, 0xda, 0x95));
        drawButton(TitleButton::Close, closeRect, QColor(0xed, 0x87, 0x96));
    }

    bool handleMouse(QtWaylandClient::QWaylandInputDevice *inputDevice,
                     const QPointF &local,
                     const QPointF &global,
                     Qt::MouseButtons b,
                     Qt::KeyboardModifiers mods) override
    {
        Q_UNUSED(global);
        Q_UNUSED(mods);

        if (isHidden())
            return false;

        QWindow *win = window();
        if (!win)
            return false;

        const QSizeF surf = surfaceLogicalSize();
        const qreal totalW = surf.width();
        const qreal totalH = surf.height();
        if (totalW <= 0.0 || totalH <= 0.0)
            return false;

        // Never intercept mouse events inside the client widget area
        const QMargins m = margins();
        if (local.x() >= m.left() && local.x() < totalW - m.right() &&
            local.y() >= m.top() && local.y() < totalH - m.bottom()) {
            if (m_hoveredButton != TitleButton::None) {
                m_hoveredButton = TitleButton::None;
                update();
            }
            if (isLeftReleased(b))
                m_pressedButton = TitleButton::None;
            setCursorShape(Qt::ArrowCursor);
            setMouseButtons(b);
            return false;
        }

        const TitleButton hitBtn = hitTestButton(local, qRound(totalW));
        if (hitBtn != m_hoveredButton) {
            m_hoveredButton = hitBtn;
            update();
        }

        if (hitBtn != TitleButton::None) {
            setCursorShape(Qt::ArrowCursor);

            if (isLeftClicked(b)) {
                m_pressedButton = hitBtn;
                setMouseButtons(b);
                return true;
            }

            if (isLeftReleased(b)) {
                const TitleButton actionBtn = m_pressedButton;
                m_pressedButton = TitleButton::None;
                setMouseButtons(b);
                if (actionBtn == hitBtn)
                    triggerButton(actionBtn);
                return true;
            }

            setMouseButtons(b);
            return true;
        }

        if (isLeftReleased(b))
            m_pressedButton = TitleButton::None;

        // Resize edges & corners (strictly within decoration margins)
        const Qt::Edges edges = resizeEdgesForPoint(local, totalW, totalH);
        if (edges != Qt::Edges()) {
            setCursorForEdges(edges);
            if (isLeftClicked(b)) {
                startResize(inputDevice, edges, b);
                setMouseButtons(b);
                return true;
            }
            setMouseButtons(b);
            return true;
        }

        setCursorShape(Qt::ArrowCursor);

        // Titlebar interactions
        if (local.y() <= TITLEBAR_HEIGHT) {
            if (isRightClicked(b)) {
                showWindowMenu(inputDevice);
                setMouseButtons(b);
                return true;
            }

            if (isLeftClicked(b)) {
                if (m_lastClickTimer.isValid() && m_lastClickTimer.elapsed() <= DOUBLE_CLICK_MS &&
                    QLineF(m_lastClickPos, local).length() <= 8.0) {
                    m_lastClickTimer.invalidate();
                    if (win->flags().testFlag(Qt::WindowMaximizeButtonHint))
                        toggleMaximize();
                    setMouseButtons(b);
                    return true;
                }

                m_lastClickTimer.restart();
                m_lastClickPos = local;
                startMove(inputDevice, b);
                setMouseButtons(b);
                return true;
            }
        }

        setMouseButtons(b);
        return false;
    }

    bool handleTouch(QtWaylandClient::QWaylandInputDevice *inputDevice,
                     const QPointF &local,
                     const QPointF &global,
                     QEventPoint::State state,
                     Qt::KeyboardModifiers mods) override
    {
        Q_UNUSED(global);
        Q_UNUSED(mods);

        if (isHidden())
            return false;

        QWindow *win = window();
        if (!win)
            return false;

        const QSizeF surf = surfaceLogicalSize();
        const int totalW = qRound(surf.width());
        const QMargins m = margins();
        if (local.x() >= m.left() && local.x() < surf.width() - m.right() &&
            local.y() >= m.top() && local.y() < surf.height() - m.bottom())
            return false;
        if (state == QEventPoint::Pressed) {
            const TitleButton hitBtn = hitTestButton(local, totalW);
            if (hitBtn != TitleButton::None) {
                m_touchButton = hitBtn;
                return true;
            }
            if (local.y() <= TITLEBAR_HEIGHT) {
                startMove(inputDevice, Qt::LeftButton);
                return true;
            }
        } else if (state == QEventPoint::Released && m_touchButton != TitleButton::None) {
            const TitleButton btn = m_touchButton;
            m_touchButton = TitleButton::None;
            if (hitTestButton(local, totalW) == btn)
                triggerButton(btn);
            return true;
        }

        return false;
    }

private:
    bool isHidden() const
    {
        if (m_hideMode == HideMode::Always)
            return true;
        if (m_hideMode == HideMode::Never)
            return false;

        const QtWaylandClient::QWaylandWindow *ww = waylandWindow();
        const Qt::WindowStates states = ww
            ? ww->windowStates()
            : (window() ? window()->windowStates() : Qt::WindowNoState);
        return states.testFlag(Qt::WindowMaximized) || states.testFlag(Qt::WindowFullScreen);
    }

    bool hasButton(TitleButton btn) const
    {
        const QWindow *win = window();
        if (!win)
            return false;

        const Qt::WindowFlags flags = win->flags();
        switch (btn) {
        case TitleButton::Close:
            return flags.testFlag(Qt::WindowCloseButtonHint);
        case TitleButton::Maximize:
            return flags.testFlag(Qt::WindowMaximizeButtonHint);
        case TitleButton::Minimize:
            return flags.testFlag(Qt::WindowMinimizeButtonHint);
        case TitleButton::None:
            return false;
        }
        return false;
    }

    QRectF buttonRect(TitleButton target, int totalWidth) const
    {
        if (!hasButton(target))
            return QRectF();

        const qreal centerY = TITLEBAR_HEIGHT / 2.0;
        qreal rightEdge = totalWidth - BUTTON_RIGHT_MARGIN;

        const TitleButton order[] = {
            TitleButton::Close,
            TitleButton::Maximize,
            TitleButton::Minimize,
        };

        for (TitleButton btn : order) {
            if (!hasButton(btn))
                continue;
            const QRectF rect(rightEdge - BUTTON_HIT_SIZE,
                              centerY - BUTTON_HIT_SIZE / 2.0,
                              BUTTON_HIT_SIZE,
                              BUTTON_HIT_SIZE);
            if (btn == target)
                return rect;
            rightEdge = rect.left() - BUTTON_SPACING;
        }

        return QRectF();
    }

    TitleButton hitTestButton(const QPointF &local, int totalWidth) const
    {
        if (local.y() < 0 || local.y() > TITLEBAR_HEIGHT)
            return TitleButton::None;

        for (TitleButton btn : { TitleButton::Close, TitleButton::Maximize, TitleButton::Minimize }) {
            const QRectF rect = buttonRect(btn, totalWidth);
            if (!rect.isNull() && rect.contains(local))
                return btn;
        }
        return TitleButton::None;
    }

    QSizeF surfaceLogicalSize() const
    {
        if (const auto *ww = waylandWindow()) {
            const QSize s = ww->surfaceSize();
            if (s.isValid() && !s.isEmpty())
                return QSizeF(s);
        }
        if (const QWindow *win = window()) {
            const QMargins m = margins();
            return QSizeF(win->width() + m.left() + m.right(),
                          win->height() + m.top() + m.bottom());
        }
        return QSizeF();
    }

    Qt::Edges resizeEdgesForPoint(const QPointF &local, qreal totalW, qreal totalH) const
    {
        Qt::Edges edges;
        const bool onLeft = local.x() < BORDER_WIDTH;
        const bool onRight = local.x() >= totalW - BORDER_WIDTH;
        const bool onTop = local.y() < TOP_RESIZE_EDGE_PX;
        const bool onBottom = local.y() >= totalH - BORDER_WIDTH;

        if (onLeft || (onTop && local.x() < CORNER_RESIZE_PX) || (onBottom && local.x() < CORNER_RESIZE_PX))
            edges |= Qt::LeftEdge;
        else if (onRight || (onTop && local.x() >= totalW - CORNER_RESIZE_PX) || (onBottom && local.x() >= totalW - CORNER_RESIZE_PX))
            edges |= Qt::RightEdge;

        if (onTop || ((onLeft || onRight) && local.y() < CORNER_RESIZE_PX))
            edges |= Qt::TopEdge;
        else if (onBottom || ((onLeft || onRight) && local.y() >= totalH - CORNER_RESIZE_PX))
            edges |= Qt::BottomEdge;

        return edges;
    }

    void setCursorShape(Qt::CursorShape shape)
    {
        if (m_cursorShape == shape)
            return;
        m_cursorShape = shape;
        if (QWindow *win = window()) {
            if (shape == Qt::ArrowCursor)
                win->unsetCursor();
            else
                win->setCursor(QCursor(shape));
        }
    }

    void setCursorForEdges(Qt::Edges edges)
    {
        const bool left = edges.testFlag(Qt::LeftEdge);
        const bool right = edges.testFlag(Qt::RightEdge);
        const bool top = edges.testFlag(Qt::TopEdge);
        const bool bottom = edges.testFlag(Qt::BottomEdge);

        if ((left && top) || (right && bottom))
            setCursorShape(Qt::SizeFDiagCursor);
        else if ((right && top) || (left && bottom))
            setCursorShape(Qt::SizeBDiagCursor);
        else if (left || right)
            setCursorShape(Qt::SizeHorCursor);
        else if (top || bottom)
            setCursorShape(Qt::SizeVerCursor);
    }

    void toggleMaximize()
    {
        QWindow *win = window();
        if (!win)
            return;
        if (win->windowStates().testFlag(Qt::WindowMaximized))
            win->showNormal();
        else
            win->showMaximized();
    }

    void triggerButton(TitleButton btn)
    {
        QWindow *win = window();
        if (!win)
            return;

        switch (btn) {
        case TitleButton::Close:
            QWindowSystemInterface::handleCloseEvent(win);
            break;
        case TitleButton::Maximize:
            toggleMaximize();
            break;
        case TitleButton::Minimize:
            win->showMinimized();
            break;
        case TitleButton::None:
            break;
        }
    }

    HideMode m_hideMode = HideMode::Maximized;
    TitleButton m_hoveredButton = TitleButton::None;
    TitleButton m_pressedButton = TitleButton::None;
    TitleButton m_touchButton = TitleButton::None;
    Qt::CursorShape m_cursorShape = Qt::ArrowCursor;
    QElapsedTimer m_lastClickTimer;
    QPointF m_lastClickPos;
};

class MmsAutohideDecorationPlugin : public QtWaylandClient::QWaylandDecorationPlugin
{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID QWaylandDecorationFactoryInterface_iid FILE "mms-autohide.json")

public:
    QtWaylandClient::QWaylandAbstractDecoration *create(const QString &key,
                                                        const QStringList &paramList) override
    {
        Q_UNUSED(paramList);
        if (key.compare(QStringLiteral("mms-autohide"), Qt::CaseInsensitive) == 0)
            return new MmsAutohideDecoration();
        return nullptr;
    }
};

} // namespace

#include "mms_autohide_decoration.moc"
